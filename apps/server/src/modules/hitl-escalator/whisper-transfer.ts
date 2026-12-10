import type { Clock } from '../../infra/clock.js';
import type { DbClient, DbTransaction } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

/** Private broker whisper context; never leaves `apps/server`. */
export interface WhisperPayload {
  readonly escalationId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
  readonly userPhone: string;
  readonly driverName: string;
  readonly loadId?: string;
  readonly reason: string;
}

interface UserPhoneLease {
  readonly escalationId: string;
  readonly campaignId: string;
  readonly expiresAtMs: number;
}

export interface WhisperTransferDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly twilio: TwilioGateway;
  readonly logger: Logger;
  readonly fromNumber: string;
  readonly ringTimeoutSec: number;
}

export interface WaitingLeg {
  readonly conferenceSid: string;
  readonly businessCallSid: string;
}

const CLOSURE_TWIML =
  '<Response><Say>Our dispatcher is unavailable right now. We sent them a ' +
  'message and they will call you back shortly. Goodbye.</Say><Hangup/></Response>';

/**
 * Owns the in-memory broker whisper state: one global dial mutex per user
 * phone, the private whisper payload map, and accept/decline/timeout effects.
 */
export class WhisperTransfer {
  private readonly deps: WhisperTransferDeps;
  private readonly payloads = new Map<string, WhisperPayload>();
  private readonly userPhoneLeases = new Map<string, UserPhoneLease>();
  private readonly userCallSids = new Map<string, string>();

  public constructor(deps: WhisperTransferDeps) {
    this.deps = deps;
  }

  /** Claims the global user-phone mutex; false when another call holds it. */
  public reserveUserPhone(payload: WhisperPayload): boolean {
    const nowMs = this.deps.clock.nowMs();
    const existing = this.userPhoneLeases.get(payload.userPhone);
    if (existing !== undefined && existing.expiresAtMs > nowMs) {
      return false;
    }
    this.payloads.set(payload.escalationId, payload);
    this.userPhoneLeases.set(payload.userPhone, {
      escalationId: payload.escalationId,
      campaignId: payload.campaignId,
      expiresAtMs: nowMs + this.deps.ringTimeoutSec * 1000 + 5_000,
    });
    return true;
  }

  public registerDialStarted(escalationId: string, userCallSid: string): void {
    this.userCallSids.set(escalationId, userCallSid);
  }

  public getPayload(escalationId: string): WhisperPayload | undefined {
    return this.payloads.get(escalationId);
  }

  public releaseUserPhone(escalationId: string): void {
    const payload = this.payloads.get(escalationId);
    if (payload === undefined) {
      return;
    }
    const lease = this.userPhoneLeases.get(payload.userPhone);
    if (lease?.escalationId === escalationId) {
      this.userPhoneLeases.delete(payload.userPhone);
    }
  }

  /** Broker pressed 1: unhold the driver, resolve, release, drop the AI leg. */
  public async accept(escalationId: string): Promise<string | undefined> {
    const payload = this.payloads.get(escalationId);
    if (payload === undefined) {
      return undefined;
    }
    try {
      await this.deps.twilio
        .setParticipantHold({
          conferenceSid: payload.conferenceSid,
          callSid: payload.businessCallSid,
          hold: false,
        })
        .catch(() => undefined);
      const nowIso = this.deps.clock.now().toISOString();
      await this.deps.db.transaction(async (tx) => {
        await this.deps.hitlRepo.resolve(tx, escalationId, JSON.stringify({}), nowIso);
        const leaseToken = await this.readDialLease(tx, payload.campaignId);
        if (leaseToken !== null) {
          await this.deps.hitlRepo.releaseDialLease(tx, {
            campaignId: payload.campaignId,
            leaseToken,
            nowIso,
          });
        }
      });
      await this.disconnectAiParticipant(payload.conferenceSid);
      return payload.conferenceSid;
    } finally {
      this.releaseUserPhone(escalationId);
      this.payloads.delete(escalationId);
      this.userCallSids.delete(escalationId);
    }
  }

  /** Broker declined or pressed the wrong digit: text the owner and close. */
  public async decline(escalationId: string): Promise<void> {
    const payload = this.payloads.get(escalationId);
    if (payload === undefined) {
      return;
    }
    try {
      const userCallSid = this.userCallSids.get(escalationId);
      if (userCallSid !== undefined) {
        await this.deps.twilio.cancelCall(userCallSid).catch(() => undefined);
      }
      await this.deps.twilio
        .sendSms({
          to: payload.userPhone,
          from: this.deps.fromNumber,
          body:
            `Freight RED alert on Load ${payload.loadId ?? 'unknown'}: ` +
            `${payload.reason}. You declined the call; the driver was told you ` +
            'will call back.',
        })
        .catch(() => undefined);
      await this.deps.twilio
        .setParticipantHold({
          conferenceSid: payload.conferenceSid,
          callSid: payload.businessCallSid,
          hold: false,
        })
        .catch(() => undefined);
      await this.deps.twilio
        .redirectCall({ callSid: payload.businessCallSid, twiml: CLOSURE_TWIML })
        .catch(() => undefined);
      const nowIso = this.deps.clock.now().toISOString();
      await this.deps.db.transaction(async (tx) => {
        await this.deps.hitlRepo.resolve(tx, escalationId, JSON.stringify({}), nowIso);
        const leaseToken = await this.readDialLease(tx, payload.campaignId);
        if (leaseToken !== null) {
          await this.deps.hitlRepo.releaseDialLease(tx, {
            campaignId: payload.campaignId,
            leaseToken,
            nowIso,
          });
        }
      });
    } finally {
      this.releaseUserPhone(escalationId);
      this.payloads.delete(escalationId);
      this.userCallSids.delete(escalationId);
    }
  }

  /** Ring timeout: alert the owner by SMS and close the waiting driver legs. */
  public async handleRingTimeout(params: {
    readonly campaignId: string;
    readonly userPhone?: string;
    readonly waitingLegs: readonly WaitingLeg[];
    readonly loadId?: string;
  }): Promise<void> {
    const userPhone = params.userPhone;
    if (userPhone !== undefined) {
      const lease = this.userPhoneLeases.get(userPhone);
      if (lease !== undefined && lease.campaignId === params.campaignId) {
        this.userPhoneLeases.delete(userPhone);
      }
      await this.deps.twilio
        .sendSms({
          to: userPhone,
          from: this.deps.fromNumber,
          body:
            `Freight RED alert on Load ${params.loadId ?? 'unknown'}: ` +
            'we could not reach you. A driver is waiting; please check the ' +
            'dispatch board.',
        })
        .catch((error: unknown) => {
          this.deps.logger.warn(
            { event: 'hitl_timeout_sms_failed', campaign_id: params.campaignId, err: error },
            'Failed to send HITL timeout SMS',
          );
        });
    }
    for (const leg of params.waitingLegs) {
      await this.deps.twilio
        .redirectCall({ callSid: leg.businessCallSid, twiml: CLOSURE_TWIML })
        .catch(() => undefined);
    }
  }

  private async readDialLease(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<string | null> {
    const rows = await tx.query<{ hitl_dial_lease_token: string | null }>(
      'SELECT hitl_dial_lease_token FROM campaigns WHERE campaign_id = $1',
      [campaignId],
    );
    return rows[0]?.hitl_dial_lease_token ?? null;
  }

  private async disconnectAiParticipant(conferenceSid: string): Promise<void> {
    try {
      const participants = await this.deps.twilio.listConferenceParticipants({
        conferenceSid,
      });
      for (const participant of participants) {
        if (participant.to?.startsWith('app:') === true) {
          await this.deps.twilio.disconnectParticipant({
            conferenceSid,
            callSid: participant.callSid,
          });
        }
      }
    } catch (error: unknown) {
      this.deps.logger.warn(
        { event: 'ai_participant_disconnect_failed', conference_sid: conferenceSid, err: error },
        'Failed to disconnect the AI participant after whisper accept',
      );
    }
  }
}
