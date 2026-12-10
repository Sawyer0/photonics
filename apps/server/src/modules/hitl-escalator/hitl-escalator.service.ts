import { randomUUID } from 'node:crypto';
import { CampaignSpecSchema } from '@swarm-voice/contracts';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient, DbTransaction } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { TimerRepo } from '../../infra/db/repositories/timer.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway, DialCallResult } from '../../infra/twilio/twilio-gateway.js';
import type { WaitingBusinessLeg } from './active-hitl-dials.js';
import type {
  HitlCoordinatorPort,
  HitlEscalationRequest,
  HitlEscalationResult,
  HitlEscalatorOptions,
} from './hitl-escalator-contracts.js';
import { buildHitlEscalatedEvent } from './hitl-escalation-events.js';
import { hashFactKeys, normalizeFactKeys } from './fact-key-normalizer.js';
import { WhisperTransfer, type WhisperPayload } from './whisper-transfer.js';

const HITL_DIAL_LEASE_MS = 20_000;

interface CampaignDialRow extends Record<string, unknown> {
  readonly active_hitl_call_sid: string | null;
  readonly hitl_dial_lease_token: string | null;
  readonly hitl_dial_expires_at: string | null;
  readonly spec_json: string | null;
}

interface WaitingCheckpointRow extends Record<string, unknown> {
  readonly target_call_id: string;
  readonly conference_name: string | null;
  readonly twilio_call_sid: string | null;
}

export class HitlEscalatorService {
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

  public constructor(options: HitlEscalatorOptions) {
    this.clock = options.clock;
    this.db = options.db;
    this.hitlRepo = options.hitlRepo;
    this.timerRepo = options.timerRepo;
    this.twilio = options.twilio;
    this.coordinator = options.coordinator;
    this.logger = options.logger;
    this.fromNumber = options.fromNumber;
    this.twimlBaseUrl = options.twimlBaseUrl;
    this.statusCallbackUrl = options.statusCallbackUrl;
    this.ringTimeoutSec = options.ringTimeoutSec ?? 14;
    this.whisper = new WhisperTransfer({
      clock: options.clock,
      db: options.db,
      hitlRepo: options.hitlRepo,
      twilio: options.twilio,
      logger: options.logger,
      fromNumber: options.fromNumber,
      ringTimeoutSec: this.ringTimeoutSec,
    });
  }

  public async escalate(request: HitlEscalationRequest): Promise<HitlEscalationResult> {
    const normalizedKeys = normalizeFactKeys(request.missingFactKeys);
    const factKeyHash = hashFactKeys(normalizedKeys);
    const nowIso = this.clock.now().toISOString();
    const candidateId = randomUUID();

    if (request.userPhone === null || !request.allowHoldAndCallUser) {
      return this.handleOmittedPhoneFallback(
        request, normalizedKeys, factKeyHash, candidateId, nowIso,
      );
    }
    const userPhone = request.userPhone;

    await this.twilio.setParticipantHold({
      conferenceSid: request.conferenceSid,
      callSid: request.businessCallSid,
      hold: true,
    });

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
      userPhone,
      driverName: request.driverName ?? 'the driver',
      reason: request.questionForUser,
      ...(request.loadId !== undefined ? { loadId: request.loadId } : {}),
    };
    if (!this.whisper.reserveUserPhone(whisperPayload)) {
      await this.db.transaction(async (tx) => {
        await this.hitlRepo.releaseDialLease(tx, {
          campaignId: request.campaignId,
          leaseToken,
          nowIso,
        });
        await this.hitlRepo.markSmsSent(tx, escalation.escalation_id, nowIso);
      });
      await this.twilio.sendSms({
        to: userPhone,
        from: this.fromNumber,
        body:
          'Freight RED alert: another broker call is active. We could not ' +
          'reach you by phone. Please check the dispatch board.',
      });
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
    let dialResult: DialCallResult;
    try {
      dialResult = await this.twilio.dialUserHitl({
        to: userPhone,
        from: this.fromNumber,
        twimlUrl,
        statusCallbackUrl: this.statusCallbackUrl,
        timeoutSeconds: this.ringTimeoutSec,
      });
    } catch (error: unknown) {
      this.whisper.releaseUserPhone(escalation.escalation_id);
      throw error;
    }
    this.whisper.registerDialStarted(escalation.escalation_id, dialResult.callSid);

    const ringStartedAtMs = this.clock.nowMs();
    const expiresAtMs = ringStartedAtMs + this.ringTimeoutSec * 1000;
    const expiresAtIso = toUtcIso(expiresAtMs);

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

  public async handleUserAnswered(
    campaignId: string,
    facts: Record<string, unknown>,
  ): Promise<void> {
    const state = await this.db.transaction(async (tx) => {
      const dial = await this.loadCampaignDialState(tx, campaignId);
      const openEscalations = await this.hitlRepo.listOpenByCampaign(tx, campaignId);
      const waitingLegs = await this.loadWaitingLegs(
        tx,
        campaignId,
        openEscalations.map((item) => item.escalation_id),
      );
      return { dial, openEscalations, waitingLegs };
    });

    if (
      state.openEscalations.length === 0 &&
      (state.dial?.active_hitl_call_sid ?? null) === null
    ) {
      return;
    }

    const nowIso = this.clock.now().toISOString();
    await this.coordinator.applyVerifiedUserFacts(campaignId, facts);

    const factsJson = JSON.stringify(facts);
    await this.db.transaction(async (tx) => {
      for (const item of state.openEscalations) {
        await this.hitlRepo.resolve(tx, item.escalation_id, factsJson, nowIso);
      }
      if (state.dial?.hitl_dial_lease_token) {
        await this.hitlRepo.releaseDialLease(tx, {
          campaignId,
          leaseToken: state.dial.hitl_dial_lease_token,
          nowIso,
        });
      }
    });

    if (state.dial?.active_hitl_call_sid) {
      await this.twilio.cancelCall(state.dial.active_hitl_call_sid);
    }
    await this.unholdWaitingLegs(state.waitingLegs);
    for (const item of state.openEscalations) {
      this.whisper.releaseUserPhone(item.escalation_id);
    }
  }

  public async checkRingTimeout(campaignId: string): Promise<boolean> {
    const state = await this.db.transaction(async (tx) => {
      const dial = await this.loadCampaignDialState(tx, campaignId);
      const openEscalations = await this.hitlRepo.listOpenByCampaign(tx, campaignId);
      const escalationIds = openEscalations.map((item) => item.escalation_id);
      const waitingLegs = await this.loadWaitingLegs(tx, campaignId, escalationIds);
      const waiterLists = await Promise.all(
        openEscalations.map(async (item) => ({
          escalation: item,
          waiters: await this.hitlRepo.listWaiters(tx, item.escalation_id),
        })),
      );
      return { dial, openEscalations, waitingLegs, waiterLists };
    });

    const leaseToken = state.dial?.hitl_dial_lease_token ?? null;
    if (leaseToken === null && state.openEscalations.length === 0) {
      return false;
    }

    const nowIso = this.clock.now().toISOString();
    const ringStartedTimes = state.openEscalations
      .map((item) => item.ring_started_at)
      .filter((value): value is string => value !== null)
      .map((value) => Date.parse(value))
      .filter((value) => Number.isFinite(value));
    if (ringStartedTimes.length > 0) {
      const deadlineMs = Math.max(...ringStartedTimes) + this.ringTimeoutSec * 1000;
      if (this.clock.nowMs() < deadlineMs) {
        return false;
      }
    }
    if (state.dial?.active_hitl_call_sid) {
      await this.twilio.cancelCall(state.dial.active_hitl_call_sid);
    }
    await this.unholdWaitingLegs(state.waitingLegs);

    if (leaseToken !== null) {
      await this.db.transaction(async (tx) => {
        await this.hitlRepo.releaseDialLease(tx, {
          campaignId,
          leaseToken,
          nowIso,
        });
      });
    }

    for (const entry of state.waiterLists) {
      const missingFactKeys = this.parseFactKeys(entry.escalation.missing_fact_keys_json);
      for (const waiter of entry.waiters) {
        await this.coordinator.checkpointAwaitingUserInfo({
          campaignId,
          targetCallId: waiter.target_call_id,
          missingFactKeys,
        });
      }
    }

    const specJson = state.dial?.spec_json;
    const parsedSpec =
      specJson === null || specJson === undefined
        ? undefined
        : CampaignSpecSchema.safeParse(JSON.parse(specJson));
    const hasOwnerPhone =
      parsedSpec?.success === true &&
      parsedSpec.data.hitl_policy.user_phone !== undefined;
    const userPhone = parsedSpec?.success === true
      ? parsedSpec.data.hitl_policy.user_phone
      : undefined;
    const loadId = parsedSpec?.success === true
      ? parsedSpec.data.targets[0]?.metadata?.['load_id']
      : undefined;
    if (parsedSpec?.success === true && parsedSpec.data.plugin_id === 'freight-swarm') {
      await this.whisper.handleRingTimeout({
        campaignId,
        waitingLegs: state.waitingLegs,
        ...(userPhone !== undefined ? { userPhone } : {}),
        ...(typeof loadId === 'string' ? { loadId } : {}),
      });
    }
    if (hasOwnerPhone) {
      this.logger.info(
        { campaign_id: campaignId, has_owner_phone: true },
        'hitl_timeout_control_room_only',
      );
    }

    this.logger.info({ campaign_id: campaignId }, 'hitl_ring_timeout');
    return true;
  }

  public getWhisperPayload(escalationId: string): WhisperPayload | undefined {
    return this.whisper.getPayload(escalationId);
  }

  /** Broker accepted: returns the driver conference name to bridge into. */
  public async acceptWhisper(escalationId: string): Promise<string | undefined> {
    return this.whisper.accept(escalationId);
  }

  public async declineWhisper(escalationId: string): Promise<void> {
    await this.whisper.decline(escalationId);
  }

  public async getQueuedQuestions(campaignId: string): Promise<readonly string[]> {    const openEscalations = await this.db.transaction(async (tx) =>
      this.hitlRepo.listOpenByCampaign(tx, campaignId),
    );
    return openEscalations.flatMap((item) =>
      this.parseFactKeys(item.missing_fact_keys_json),
    );
  }

  private async loadCampaignDialState(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<CampaignDialRow | undefined> {
    const rows = await tx.query<CampaignDialRow>(
      `SELECT active_hitl_call_sid, hitl_dial_lease_token, hitl_dial_expires_at, spec_json
       FROM campaigns
       WHERE campaign_id = $1`,
      [campaignId],
    );
    return rows[0];
  }

  private async loadWaitingLegs(
    tx: DbTransaction,
    campaignId: string,
    escalationIds: readonly string[],
  ): Promise<readonly WaitingBusinessLeg[]> {
    if (escalationIds.length === 0) {
      return [];
    }
    const waiterSets = await Promise.all(
      escalationIds.map((id) => this.hitlRepo.listWaiters(tx, id)),
    );
    const targetCallIds = new Set<string>();
    for (const list of waiterSets) {
      for (const waiter of list) {
        targetCallIds.add(waiter.target_call_id);
      }
    }
    if (targetCallIds.size === 0) {
      return [];
    }
    const rows = await tx.query<WaitingCheckpointRow>(
      `SELECT target_call_id, conference_name, twilio_call_sid
       FROM call_checkpoints
       WHERE campaign_id = $1
         AND conference_name IS NOT NULL
         AND twilio_call_sid IS NOT NULL`,
      [campaignId],
    );
    const legs: WaitingBusinessLeg[] = [];
    for (const row of rows) {
      if (
        targetCallIds.has(row.target_call_id)
        && row.conference_name !== null
        && row.twilio_call_sid !== null
      ) {
        legs.push({
          targetCallId: row.target_call_id,
          conferenceSid: row.conference_name,
          businessCallSid: row.twilio_call_sid,
        });
      }
    }
    return legs;
  }

  private parseFactKeys(rawJson: string): readonly string[] {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === 'string');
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

  private async unholdWaitingLegs(legs: readonly WaitingBusinessLeg[]): Promise<void> {
    for (const leg of legs) {
      await this.twilio.setParticipantHold({
        conferenceSid: leg.conferenceSid,
        callSid: leg.businessCallSid,
        hold: false,
      });
    }
  }
}
