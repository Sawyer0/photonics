import { CampaignSpecSchema } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient, DbTransaction } from '../../infra/db/client.js';
import type { HitlRepo } from '../../infra/db/repositories/hitl.repo.js';
import {
  OWNER_USER_KEY,
  type UserEndpointRepo,
} from '../../infra/db/repositories/user-endpoint.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { WaitingBusinessLeg } from './active-hitl-dials.js';
import type { HitlCoordinatorPort } from './hitl-escalator-contracts.js';
import type { WhisperTransfer } from './whisper-transfer.js';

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

export interface HitlCallResolutionDeps {
  readonly clock: Clock;
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly userEndpointRepo: UserEndpointRepo;
  readonly twilio: TwilioGateway;
  readonly coordinator: HitlCoordinatorPort;
  readonly whisper: WhisperTransfer;
  readonly logger: Logger;
  readonly ringTimeoutSec: number;
}

/** Resolves owner answers and enforces the 14-second ring timeout. */
export class HitlCallResolution {
  private readonly clock: Clock;
  private readonly db: DbClient;
  private readonly hitlRepo: HitlRepo;
  private readonly userEndpointRepo: UserEndpointRepo;
  private readonly twilio: TwilioGateway;
  private readonly coordinator: HitlCoordinatorPort;
  private readonly whisper: WhisperTransfer;
  private readonly logger: Logger;
  private readonly ringTimeoutSec: number;

  public constructor(deps: HitlCallResolutionDeps) {
    this.clock = deps.clock;
    this.db = deps.db;
    this.hitlRepo = deps.hitlRepo;
    this.userEndpointRepo = deps.userEndpointRepo;
    this.twilio = deps.twilio;
    this.coordinator = deps.coordinator;
    this.whisper = deps.whisper;
    this.logger = deps.logger;
    this.ringTimeoutSec = deps.ringTimeoutSec;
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
      await this.whisper.releaseUserEndpoint(item.escalation_id);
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
    const ownerEndpoint = await this.db.transaction((tx) =>
      this.userEndpointRepo.findPrimaryByUserKey(tx, OWNER_USER_KEY),
    );
    // SMS can only reach a phone endpoint; a SIP-only dispatcher stays in the
    // Control Room instead of silently texting a SIP URI.
    const userEndpoint =
      ownerEndpoint?.kind === 'phone' ? ownerEndpoint.address : undefined;
    if (ownerEndpoint?.kind === 'sip') {
      this.logger.info(
        { campaign_id: campaignId, endpoint_kind: ownerEndpoint.kind },
        'hitl_timeout_sms_skipped_sip_endpoint',
      );
    }
    const loadId = parsedSpec?.success === true
      ? parsedSpec.data.targets[0]?.metadata?.['load_id']
      : undefined;
    if (parsedSpec?.success === true && parsedSpec.data.plugin_id === 'freight-swarm') {
      await this.whisper.handleRingTimeout({
        campaignId,
        waitingLegs: state.waitingLegs,
        smsFallback: parsedSpec.data.hitl_policy.sms_fallback,
        ...(userEndpoint !== undefined ? { userEndpoint } : {}),
        ...(typeof loadId === 'string' ? { loadId } : {}),
      });
    }
    if (ownerEndpoint !== null) {
      this.logger.info(
        { campaign_id: campaignId, has_owner_endpoint: true },
        'hitl_timeout_control_room_only',
      );
    } else {
      this.logger.warn(
        { campaign_id: campaignId },
        'hitl_timeout_no_owner_endpoint',
      );
    }

    this.logger.info({ campaign_id: campaignId }, 'hitl_ring_timeout');
    return true;
  }

  public async getQueuedQuestions(campaignId: string): Promise<readonly string[]> {
    const openEscalations = await this.db.transaction(async (tx) =>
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
