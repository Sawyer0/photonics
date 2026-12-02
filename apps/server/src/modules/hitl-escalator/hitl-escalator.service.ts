import { randomUUID } from 'node:crypto';
import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { TimerRepo } from '../../infra/db/repositories/timer.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import {
  ActiveHitlDials,
  type WaitingBusinessLeg,
} from './active-hitl-dials.js';
import type {
  HitlCoordinatorPort,
  HitlEscalationRequest,
  HitlEscalationResult,
  HitlEscalatorOptions,
} from './hitl-escalator-contracts.js';
import { buildHitlEscalatedEvent } from './hitl-escalation-events.js';
import { hashFactKeys, normalizeFactKeys } from './fact-key-normalizer.js';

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
  private readonly activeDials = new ActiveHitlDials();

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
  }

  public async escalate(request: HitlEscalationRequest): Promise<HitlEscalationResult> {
    return this.activeDials.withCampaignLock(
      request.campaignId,
      () => this.escalateLocked(request),
    );
  }

  private async escalateLocked(request: HitlEscalationRequest): Promise<HitlEscalationResult> {
    const normalizedKeys = normalizeFactKeys(request.missingFactKeys);
    const factKeyHash = hashFactKeys(normalizedKeys);
    const nowIso = this.clock.now().toISOString();
    const candidateId = randomUUID();

    if (request.userPhone === null || !request.allowHoldAndCallUser) {
      return this.handleOmittedPhoneFallback(
        request, normalizedKeys, factKeyHash, candidateId, nowIso,
      );
    }

    await this.twilio.setParticipantHold({
      conferenceSid: request.conferenceSid,
      callSid: request.businessCallSid,
      hold: true,
    });

    const { escalation, created } = await this.db.transaction(async (tx) =>
      this.hitlRepo.findOrCreateOpen(tx, {
        escalationId: candidateId,
        campaignId: request.campaignId,
        factKeyHash,
        missingFactKeysJson: JSON.stringify(normalizedKeys),
        targetCallId: request.targetCallId,
        nowIso,
      }),
    );

    const existingDial = this.activeDials.get(request.campaignId);
    if (existingDial) {
      this.activeDials.attach(
        existingDial,
        {
          escalationId: escalation.escalation_id,
          targetCallId: request.targetCallId,
          conferenceSid: request.conferenceSid,
          businessCallSid: request.businessCallSid,
          missingFactKeys: normalizedKeys,
          questionForUser: request.questionForUser,
        },
        created,
      );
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

    const dialResult = await this.twilio.dialUserHitl({
      to: request.userPhone,
      from: this.fromNumber,
      twimlUrl: `${this.twimlBaseUrl}/twiml/hitl/${request.campaignId}`,
      statusCallbackUrl: this.statusCallbackUrl,
      timeoutSeconds: this.ringTimeoutSec,
    });

    const ringStartedAtMs = this.clock.nowMs();
    const expiresAtMs = ringStartedAtMs + this.ringTimeoutSec * 1000;
    const expiresAtIso = toUtcIso(expiresAtMs);

    await this.db.transaction(async (tx) => {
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

    this.activeDials.set(request.campaignId, {
      campaignId: request.campaignId,
      userPhone: request.userPhone,
      userCallSid: dialResult.callSid,
      ringStartedAtMs,
      expiresAtMs,
      attachedEscalations: [
        {
          escalationId: escalation.escalation_id,
          targetCallId: request.targetCallId,
          missingFactKeys: normalizedKeys,
          questionForUser: request.questionForUser,
        },
      ],
      waitingLegs: [
        {
          targetCallId: request.targetCallId,
          conferenceSid: request.conferenceSid,
          businessCallSid: request.businessCallSid,
        },
      ],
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
    const activeDial = this.activeDials.get(campaignId);
    if (!activeDial) {
      return;
    }
    this.activeDials.delete(campaignId);

    const nowIso = this.clock.now().toISOString();
    await this.coordinator.applyVerifiedUserFacts(campaignId, facts);

    const factsJson = JSON.stringify(facts);
    await this.db.transaction(async (tx) => {
      for (const item of activeDial.attachedEscalations) {
        await this.hitlRepo.resolve(tx, item.escalationId, factsJson, nowIso);
      }
    });

    await this.twilio.cancelCall(activeDial.userCallSid);
    await this.unholdWaitingLegs(activeDial.waitingLegs);
  }

  public async checkRingTimeout(campaignId: string): Promise<boolean> {
    const activeDial = this.activeDials.get(campaignId);
    if (!activeDial || this.clock.nowMs() < activeDial.expiresAtMs) {
      return false;
    }
    this.activeDials.delete(campaignId);

    const nowIso = this.clock.now().toISOString();
    await this.twilio.cancelCall(activeDial.userCallSid);
    await this.unholdWaitingLegs(activeDial.waitingLegs);

    for (const item of activeDial.attachedEscalations) {
      await this.coordinator.checkpointAwaitingUserInfo({
        campaignId,
        targetCallId: item.targetCallId,
        missingFactKeys: item.missingFactKeys,
      });
    }

    await this.db.transaction(async (tx) => {
      for (const item of activeDial.attachedEscalations) {
        await this.hitlRepo.markSmsSent(tx, item.escalationId, nowIso);
      }
    });

    const questions = activeDial.attachedEscalations.map((item) => item.questionForUser);
    const numbered = questions.map((q, i) => `${String(i + 1)}. ${q}`).join('\n');
    const smsBody = `Swarm needs info to continue:\n${numbered}`;
    await this.twilio.sendSms({
      to: activeDial.userPhone,
      from: this.fromNumber,
      body: smsBody,
    });

    this.logger.info({ campaign_id: campaignId }, 'hitl_ring_timeout');
    return true;
  }

  public getQueuedQuestions(campaignId: string): readonly string[] {
    return this.activeDials.getQueuedQuestions(campaignId);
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
