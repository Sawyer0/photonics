import { randomUUID } from 'node:crypto';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { TimerRepo } from '../../infra/db/repositories/timer.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { DialCallResult, TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type {
  HitlCoordinatorPort,
  HitlEscalationRequest,
  HitlEscalationResult,
} from './hitl-escalator-contracts.js';
import { buildHitlEscalatedEvent } from './hitl-escalation-events.js';
import { hashFactKeys, normalizeFactKeys } from './fact-key-normalizer.js';
import type { WhisperPayload, WhisperTransfer } from './whisper-transfer.js';

const HITL_DIAL_LEASE_MS = 20_000;

export interface HitlEscalationDialerDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly timerRepo: TimerRepo;
  readonly twilio: TwilioGateway;
  readonly coordinator: HitlCoordinatorPort;
  readonly logger: Logger;
  readonly fromNumber: string;
  readonly twimlBaseUrl: string;
  readonly statusCallbackUrl: string;
  readonly ringTimeoutSec: number;
  readonly whisper: WhisperTransfer;
}

/** Claims the dial lease, dials the owner, and schedules the ring timeout. */
export class HitlEscalationDialer {
  private readonly clock: Clock;
  private readonly db: DbClient;
  private readonly hitlRepo: HitlRepo;
  private readonly timerRepo: TimerRepo;
  private readonly twilio: TwilioGateway;
  private readonly coordinator: HitlCoordinatorPort;
  private readonly logger: Logger;
  private readonly fromNumber: string;
  private readonly twimlBaseUrl: string;
  private readonly statusCallbackUrl: string;
  private readonly ringTimeoutSec: number;
  private readonly whisper: WhisperTransfer;

  public constructor(deps: HitlEscalationDialerDeps) {
    this.clock = deps.clock;
    this.db = deps.db;
    this.hitlRepo = deps.hitlRepo;
    this.timerRepo = deps.timerRepo;
    this.twilio = deps.twilio;
    this.coordinator = deps.coordinator;
    this.logger = deps.logger;
    this.fromNumber = deps.fromNumber;
    this.twimlBaseUrl = deps.twimlBaseUrl;
    this.statusCallbackUrl = deps.statusCallbackUrl;
    this.ringTimeoutSec = deps.ringTimeoutSec;
    this.whisper = deps.whisper;
  }

  public async escalate(
    request: HitlEscalationRequest,
  ): Promise<HitlEscalationResult> {
    const normalizedKeys = normalizeFactKeys(request.missingFactKeys);
    const factKeyHash = hashFactKeys(normalizedKeys);
    const nowIso = this.clock.now().toISOString();
    const candidateId = randomUUID();

    if (request.userEndpoint === null || !request.allowHoldAndCallUser) {
      return this.handleOmittedPhoneFallback(
        request, normalizedKeys, factKeyHash, candidateId, nowIso,
      );
    }
    const userEndpoint = request.userEndpoint;

    const leaseToken = randomUUID();
    const leaseExpiresAtIso = toUtcIso(this.clock.nowMs() + HITL_DIAL_LEASE_MS);

    const { escalation, created, claimed } = await this.db.transaction(async (tx) => {
      const found = await this.hitlRepo.findOrCreateOpen(tx, {
        escalationId: candidateId,
        campaignId: request.campaignId,
        factKeyHash,
        missingFactKeysJson: JSON.stringify(normalizedKeys),
        targetCallId: request.targetCallId,
        nowIso,
      });
      const leaseClaimed = await this.hitlRepo.claimDialLease(tx, {
        campaignId: request.campaignId,
        leaseToken,
        nowIso,
        expiresAt: leaseExpiresAtIso,
      });
      await tx.execute(
        `UPDATE call_checkpoints
         SET conference_name = $1, twilio_call_sid = $2, updated_at = $3
         WHERE target_call_id = $4 AND campaign_id = $5`,
        [
          request.conferenceSid,
          request.businessCallSid,
          nowIso,
          request.targetCallId,
          request.campaignId,
        ],
      );
      return { ...found, claimed: leaseClaimed };
    });

    if (!claimed) {
      if (request.warmTransfer !== true) {
        await this.twilio.setParticipantHold({
          conferenceSid: request.conferenceSid,
          callSid: request.businessCallSid,
          hold: true,
        });
      }
      await this.coordinator.emitEvent(buildHitlEscalatedEvent({
        campaignId: request.campaignId,
        targetCallId: request.targetCallId,
        missingFactKeys: normalizedKeys,
        factKeyHash,
        occurredAt: nowIso,
      }));
      return {
        escalationId: escalation.escalation_id,
        factKeyHash,
        status: 'COALESCED_TO_ACTIVE_DIAL',
        coalesced: true,
        dialInitiated: false,
      };
    }

    const whisperPayload: WhisperPayload = {
      escalationId: escalation.escalation_id,
      campaignId: request.campaignId,
      targetCallId: request.targetCallId,
      conferenceSid: request.conferenceSid,
      businessCallSid: request.businessCallSid,
      userEndpoint,
      driverName: request.driverName ?? 'the driver',
      reason: request.questionForUser,
      smsFallback: request.smsFallback !== false,
      ...(request.loadId !== undefined ? { loadId: request.loadId } : {}),
    };
    if (!await this.whisper.reserveUserEndpoint(whisperPayload)) {
      await this.db.transaction(async (tx) => {
        await this.hitlRepo.releaseDialLease(tx, {
          campaignId: request.campaignId,
          leaseToken,
          nowIso,
        });
        await this.hitlRepo.markSmsSent(tx, escalation.escalation_id, nowIso);
      });
      if (request.smsFallback !== false) {
        await this.twilio.sendSms({
          to: userEndpoint,
          from: this.fromNumber,
          body:
            'Freight RED alert: another broker call is active. We could not ' +
            'reach you by phone. Please check the dispatch board.',
        });
      }
      await this.coordinator.emitEvent(buildHitlEscalatedEvent({
        campaignId: request.campaignId,
        targetCallId: request.targetCallId,
        missingFactKeys: normalizedKeys,
        factKeyHash,
        occurredAt: nowIso,
      }));
      return {
        escalationId: escalation.escalation_id,
        factKeyHash,
        status: 'BUSY_SMS_FALLBACK',
        coalesced: false,
        dialInitiated: false,
      };
    }

    const twimlUrl = request.warmTransfer === true
      ? `${this.twimlBaseUrl}/twiml/whisper/${escalation.escalation_id}`
      : `${this.twimlBaseUrl}/twiml/hitl/${request.campaignId}`;
    if (request.warmTransfer !== true) {
      // Non-freight flows hold before dialing; freight holds only after the
      // AI transfer announcement has finished playing.
      await this.twilio.setParticipantHold({
        conferenceSid: request.conferenceSid,
        callSid: request.businessCallSid,
        hold: true,
      });
    }
    let dialResult: DialCallResult;
    try {
      dialResult = await this.twilio.dialUserHitl({
        to: userEndpoint,
        from: this.fromNumber,
        twimlUrl,
        statusCallbackUrl: this.statusCallbackUrl,
        timeoutSeconds: this.ringTimeoutSec,
      });
    } catch (error: unknown) {
      await this.whisper.releaseUserEndpoint(escalation.escalation_id);
      throw error;
    }
    await this.whisper.registerDialStarted(escalation.escalation_id, dialResult.callSid);

    const expiresAtIso = toUtcIso(this.clock.nowMs() + this.ringTimeoutSec * 1000);
    await this.db.transaction(async (tx) => {
      await this.hitlRepo.attachCallSidToDialLease(tx, {
        campaignId: request.campaignId,
        leaseToken,
        callSid: dialResult.callSid,
        nowIso,
      });
      await this.hitlRepo.markRinging(
        tx,
        escalation.escalation_id,
        dialResult.callSid,
        nowIso,
      );
      await this.timerRepo.schedule(tx, {
        timer_id: `${request.campaignId}:HITL_RING_TIMEOUT:${escalation.escalation_id}`,
        campaign_id: request.campaignId,
        target_call_id: request.targetCallId,
        timer_type: 'HITL_RING_TIMEOUT',
        payload_json: JSON.stringify({ escalation_id: escalation.escalation_id }),
        fire_at: expiresAtIso,
        status: 'PENDING',
        claimed_at: null,
        created_at: nowIso,
      });
    });

    await this.coordinator.emitEvent(buildHitlEscalatedEvent({
      campaignId: request.campaignId,
      targetCallId: request.targetCallId,
      missingFactKeys: normalizedKeys,
      factKeyHash,
      occurredAt: nowIso,
    }));
    await this.coordinator.emitEvent({
      type: 'HITL_RING_STARTED',
      campaign_id: request.campaignId,
      escalation_id: escalation.escalation_id,
      expires_at: expiresAtIso,
      occurred_at: nowIso,
    });

    this.logger.info(
      { campaign_id: request.campaignId, target_call_id: request.targetCallId },
      'hitl_dial_started',
    );

    return {
      escalationId: escalation.escalation_id,
      factKeyHash,
      status: 'DIALING_USER',
      coalesced: !created,
      dialInitiated: true,
    };
  }

  private async handleOmittedPhoneFallback(
    request: HitlEscalationRequest,
    normalizedKeys: readonly string[],
    factKeyHash: string,
    escalationId: string,
    nowIso: string,
  ): Promise<HitlEscalationResult> {
    const { escalation } = await this.db.transaction(async (tx) =>
      this.hitlRepo.findOrCreateOpen(tx, {
        escalationId,
        campaignId: request.campaignId,
        factKeyHash,
        missingFactKeysJson: JSON.stringify(normalizedKeys),
        targetCallId: request.targetCallId,
        nowIso,
      }),
    );
    await this.coordinator.emitEvent(buildHitlEscalatedEvent({
      campaignId: request.campaignId, targetCallId: request.targetCallId,
      missingFactKeys: normalizedKeys, factKeyHash, occurredAt: nowIso,
    }));
    await this.coordinator.checkpointAwaitingUserInfo({
      campaignId: request.campaignId, targetCallId: request.targetCallId,
      missingFactKeys: normalizedKeys,
    });
    return {
      escalationId: escalation.escalation_id, factKeyHash,
      status: 'AWAITING_USER_INFO', coalesced: false, dialInitiated: false,
    };
  }
}
