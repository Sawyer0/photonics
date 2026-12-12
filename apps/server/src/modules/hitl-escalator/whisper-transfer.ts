import { toUtcIso, type Clock } from '../../infra/clock.js';
import type { DbClient, DbTransaction } from '../../infra/db/client.js';
import type { HitlDialRepo } from '../../infra/db/repositories/hitl-dial.repo.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import { disconnectAiParticipant } from './whisper-participant.js';

/** Private broker whisper context; never leaves `apps/server`. */
export interface WhisperPayload {
  readonly escalationId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
  readonly userEndpoint: string;
  readonly driverName: string;
  readonly loadId?: string;
  readonly reason: string;
  /** Mirrors hitl_policy.sms_fallback; false suppresses every HITL text. */
  readonly smsFallback: boolean;
}

export interface WhisperTransferDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly hitlDialRepo: HitlDialRepo;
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
 * Owns broker whisper transfer state. The global owner-endpoint mutex and the
 * whisper payload are persisted, so a restart during an active ring can still
 * resolve the prompt; the in-memory map is only a write-through cache.
 */
export class WhisperTransfer {
  private readonly deps: WhisperTransferDeps;
  private readonly payloads = new Map<string, WhisperPayload>();

  public constructor(deps: WhisperTransferDeps) {
    this.deps = deps;
  }

  /** Claims the global owner-endpoint mutex; false when another call holds it. */
  public async reserveUserEndpoint(payload: WhisperPayload): Promise<boolean> {
    const nowIso = this.deps.clock.now().toISOString();
    const expiresAt = toUtcIso(
      this.deps.clock.nowMs() + this.deps.ringTimeoutSec * 1000 + 5_000,
    );
    const claimed = await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.claimUserEndpointLease(tx, {
        userEndpoint: payload.userEndpoint,
        escalationId: payload.escalationId,
        campaignId: payload.campaignId,
        expiresAt,
        nowIso,
      }),
    );
    if (!claimed) {
      return false;
    }
    await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.saveWhisperContext(tx, {
        escalationId: payload.escalationId,
        campaignId: payload.campaignId,
        targetCallId: payload.targetCallId,
        conferenceSid: payload.conferenceSid,
        businessCallSid: payload.businessCallSid,
        userEndpoint: payload.userEndpoint,
        driverName: payload.driverName,
        ...(payload.loadId !== undefined ? { loadId: payload.loadId } : {}),
        reason: payload.reason,
        smsFallback: payload.smsFallback,
        nowIso,
      }),
    );
    this.payloads.set(payload.escalationId, payload);
    return true;
  }

  public async registerDialStarted(
    escalationId: string,
    userCallSid: string,
  ): Promise<void> {
    await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.attachWhisperUserCallSid(tx, {
        escalationId,
        callSid: userCallSid,
        nowIso: this.deps.clock.now().toISOString(),
      }),
    );
  }

  public async getPayload(escalationId: string): Promise<WhisperPayload | undefined> {
    const cached = this.payloads.get(escalationId);
    if (cached !== undefined) {
      return cached;
    }
    const row = await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.findWhisperContext(tx, escalationId),
    );
    if (row === null) {
      return undefined;
    }
    const payload: WhisperPayload = {
      escalationId: row.escalation_id,
      campaignId: row.campaign_id,
      targetCallId: row.target_call_id,
      conferenceSid: row.conference_sid,
      businessCallSid: row.business_call_sid,
      userEndpoint: row.user_endpoint,
      driverName: row.driver_name,
      reason: row.reason,
      smsFallback: !(row.sms_fallback === false || row.sms_fallback === 0),
      ...(row.load_id !== null ? { loadId: row.load_id } : {}),
    };
    this.payloads.set(escalationId, payload);
    return payload;
  }

  /** Releases the mutex and drops the persisted context for one escalation. */
  public async releaseUserEndpoint(escalationId: string): Promise<void> {
    const payload = await this.getPayload(escalationId);
    if (payload !== undefined) {
      await this.cleanup(payload);
    }
  }

  /** Broker pressed 1: unhold the driver, resolve, release, drop the AI leg. */
  public async accept(escalationId: string): Promise<string | undefined> {
    const payload = await this.getPayload(escalationId);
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
      await disconnectAiParticipant(
        { twilio: this.deps.twilio, logger: this.deps.logger },
        payload.conferenceSid,
      );
      return payload.conferenceSid;
    } finally {
      await this.cleanup(payload);
    }
  }

  /** Broker declined or pressed the wrong digit: text the owner and close. */
  public async decline(escalationId: string): Promise<void> {
    const payload = await this.getPayload(escalationId);
    if (payload === undefined) {
      return;
    }
    try {
      const userCallSid = await this.loadUserCallSid(escalationId);
      if (userCallSid !== undefined) {
        await this.deps.twilio.cancelCall(userCallSid).catch(() => undefined);
      }
      if (payload.smsFallback) {
        await this.deps.twilio
          .sendSms({
            to: payload.userEndpoint,
            from: this.deps.fromNumber,
            body:
              `Freight RED alert on Load ${payload.loadId ?? 'unknown'}: ` +
              `${payload.reason}. You declined the call; the driver was told you ` +
              'will call back.',
          })
          .catch(() => undefined);
      }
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
      await this.cleanup(payload);
    }
  }

  /** Ring timeout: alert the owner by SMS and close the waiting driver legs. */
  public async handleRingTimeout(params: {
    readonly campaignId: string;
    readonly userEndpoint?: string;
    readonly waitingLegs: readonly WaitingLeg[];
    readonly loadId?: string;
    readonly smsFallback?: boolean;
  }): Promise<void> {
    await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.releaseUserEndpointLeaseByCampaign(
        tx,
        params.campaignId,
      ),
    );
    const userEndpoint = params.userEndpoint;
    if (userEndpoint !== undefined && params.smsFallback !== false) {
      await this.deps.twilio
        .sendSms({
          to: userEndpoint,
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

  private async cleanup(payload: WhisperPayload): Promise<void> {
    try {
      await this.deps.db.transaction(async (tx) => {
        await this.deps.hitlDialRepo.releaseUserEndpointLease(tx, {
          userEndpoint: payload.userEndpoint,
          escalationId: payload.escalationId,
        });
        await this.deps.hitlDialRepo.deleteWhisperContext(
          tx,
          payload.escalationId,
        );
      });
    } catch (error: unknown) {
      this.deps.logger.warn(
        { event: 'whisper_cleanup_failed', escalation_id: payload.escalationId, err: error },
        'Failed to release the owner dial lease',
      );
    }
    this.payloads.delete(payload.escalationId);
  }

  private async loadUserCallSid(escalationId: string): Promise<string | undefined> {
    const row = await this.deps.db.transaction((tx) =>
      this.deps.hitlDialRepo.findWhisperContext(tx, escalationId),
    );
    return row?.user_call_sid ?? undefined;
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

}
