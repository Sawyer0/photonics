import type { CoordinatorEvent } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type {
  DbClient,
  DbTransaction,
  ExecuteResult,
} from '../../src/infra/db/client.js';
import type {
  HitlEscalationRow,
  HitlRepo,
} from '../../src/infra/db/repositories/hitl.repo.js';
import type { HitlDialRepo } from '../../src/infra/db/repositories/hitl-dial.repo.js';
import type {
  ScheduledTimerRow,
  TimerRepo,
} from '../../src/infra/db/repositories/timer.repo.js';
import { createLogger, type Logger } from '../../src/infra/logger.js';
import type { TwilioGateway } from '../../src/infra/twilio/twilio-gateway.js';
import type { HitlCoordinatorPort } from '../../src/modules/hitl-escalator/hitl-escalator-contracts.js';
import { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { createInMemoryHitlDialRepo } from './hitl-dial-test-deps.js';

export function createMockLogger(): Logger {
  return createLogger('silent');
}

export function createMockTwilio(): TwilioGateway & {
  readonly calls: {
    hold: Array<{ conferenceSid: string; callSid: string; hold: boolean }>;
    dialUserHitl: number;
    cancelCall: string[];
    sendSms: Array<{ to: string; body: string }>;
  };
} {
  const calls: {
    hold: Array<{ conferenceSid: string; callSid: string; hold: boolean }>;
    dialUserHitl: number;
    cancelCall: string[];
    sendSms: Array<{ to: string; body: string }>;
  } = {
    hold: [],
    dialUserHitl: 0,
    cancelCall: [],
    sendSms: [],
  };

  return {
    calls,
    dialConferenceTarget: async () => ({ callSid: 'CA_BIZ' }),
    attachAiParticipant: async () => ({ callSid: 'CA_AI' }),
    setParticipantHold: async (options) => {
      calls.hold.push({
        conferenceSid: options.conferenceSid,
        callSid: options.callSid,
        hold: options.hold,
      });
    },
    setParticipantMuted: async () => {},
    completeConference: async () => {},
    bridgeUserTakeover: async () => ({ callSid: 'CA_BRIDGE' }),
    disconnectParticipant: async () => {},
    dialUserHitl: async () => {
      calls.dialUserHitl += 1;
      return { callSid: `CA_USER_${String(calls.dialUserHitl)}` };
    },
    cancelCall: async (callSid) => {
      calls.cancelCall.push(callSid);
    },
    redirectCall: async () => {},
    listConferenceParticipants: async () => [],
    sendSms: async (options) => {
      calls.sendSms.push({ to: options.to, body: options.body });
      return { messageSid: 'SM_1' };
    },
    mintVoiceToken: async () => 'tok',
  };
}

export function createInMemoryHitlDeps(seed?: {
  readonly specJson?: string;
  readonly userEndpoints?: readonly {
    readonly kind: 'phone' | 'sip';
    readonly address: string;
    readonly userKey?: string;
  }[];
}): {
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly hitlDialRepo: HitlDialRepo;
  readonly timerRepo: TimerRepo;
  readonly rows: Map<string, HitlEscalationRow>;
} {
  const rows = new Map<string, HitlEscalationRow>();
  const waitersByEscalation = new Map<string, Set<string>>();
  const campaignStates = new Map<string, {
    active_hitl_call_sid: string | null;
    hitl_dial_lease_token: string | null;
    hitl_dial_expires_at: string | null;
    spec_json: string | null;
  }>();
  const transaction: DbTransaction = {
    dialect: 'sqlite',
    query: async <TRow extends Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<readonly TRow[]> => {
      const campaignId = params?.[0];
      if (sql.includes('FROM campaigns') && typeof campaignId === 'string') {
        const state = campaignStates.get(campaignId);
        return state ? [state as unknown as TRow] : [];
      }
      if (sql.includes('FROM hitl_escalations') && typeof campaignId === 'string') {
        return Array.from(rows.values()).filter(
          (row) => row.campaign_id === campaignId,
        ) as unknown as TRow[];
      }
      if (sql.includes('FROM user_endpoints') && typeof campaignId === 'string') {
        const endpoints = (seed?.userEndpoints ?? [])
          .filter((endpoint) => (endpoint.userKey ?? 'owner') === campaignId)
          .sort((left, right) =>
            left.kind === right.kind ? 0 : left.kind === 'phone' ? -1 : 1,
          )
          .map((endpoint, index) => ({
            id: `ue_${String(index)}`,
            user_key: endpoint.userKey ?? 'owner',
            kind: endpoint.kind,
            address: endpoint.address,
            created_at: '2026-12-02T12:00:00.000Z',
          }));
        return endpoints as unknown as TRow[];
      }
      return [];
    },
    execute: async (): Promise<ExecuteResult> => ({ rowCount: 1 }),
  };
  const db: DbClient = {
    ...transaction,
    transaction: async <T>(run: (tx: DbTransaction) => Promise<T>): Promise<T> =>
      run(transaction),
    execRaw: async () => {},
    close: async () => {},
  };

  const activeDialLeases = new Set<string>();
  const hitlRepo: HitlRepo = {
    findOrCreateOpen: async (_tx, params) => {
      for (const existing of rows.values()) {
        if (
          existing.campaign_id === params.campaignId
          && existing.fact_key_hash === params.factKeyHash
          && ['PENDING', 'RINGING', 'SMS_SENT', 'AWAITING_ASYNC_REPLY'].includes(existing.status)
        ) {
          const waiters = waitersByEscalation.get(existing.escalation_id) ?? new Set<string>();
          waiters.add(params.targetCallId);
          waitersByEscalation.set(existing.escalation_id, waiters);
          return { escalation: existing, created: false };
        }
      }
      const created: HitlEscalationRow = {
        escalation_id: params.escalationId,
        campaign_id: params.campaignId,
        fact_key_hash: params.factKeyHash,
        missing_fact_keys_json: params.missingFactKeysJson,
        status: 'PENDING',
        user_call_sid: null,
        ring_started_at: null,
        resolved_facts_json: null,
        created_at: params.nowIso,
        updated_at: params.nowIso,
      };
      rows.set(created.escalation_id, created);
      waitersByEscalation.set(created.escalation_id, new Set([params.targetCallId]));
      return { escalation: created, created: true };
    },
    markRinging: async (_tx, id, callSid, nowIso) => {
      const row = rows.get(id);
      if (row) {
        rows.set(row.escalation_id, {
          ...row,
          status: 'RINGING',
          user_call_sid: callSid,
          ring_started_at: nowIso,
        });
      }
    },
    markSmsSent: async (_tx, id, nowIso) => {
      const row = rows.get(id);
      if (row) {
        rows.set(row.escalation_id, { ...row, status: 'SMS_SENT', updated_at: nowIso });
      }
    },
    resolve: async (_tx, id, factsJson, nowIso) => {
      const row = rows.get(id);
      if (row) {
        rows.set(row.escalation_id, {
          ...row,
          status: 'RESOLVED',
          resolved_facts_json: factsJson,
          updated_at: nowIso,
        });
      }
    },
    listOpenByCampaign: async (_tx, campaignId) =>
      Array.from(rows.values()).filter(
        (r) =>
          r.campaign_id === campaignId
          && ['PENDING', 'RINGING', 'SMS_SENT', 'AWAITING_ASYNC_REPLY'].includes(r.status),
      ),
    listWaiters: async (_tx, escalationId) =>
      Array.from(waitersByEscalation.get(escalationId) ?? [])
        .map((targetCallId) => ({
          escalation_id: escalationId,
          target_call_id: targetCallId,
          created_at: '2026-12-02T12:00:00.000Z',
        })),
    claimDialLease: async (_tx, params) => {
      if (activeDialLeases.has(params.campaignId)) {
        return false;
      }
      activeDialLeases.add(params.campaignId);
      campaignStates.set(params.campaignId, {
        active_hitl_call_sid: null,
        hitl_dial_lease_token: params.leaseToken,
        hitl_dial_expires_at: params.expiresAt,
        spec_json: seed?.specJson ?? null,
      });
      return true;
    },
    attachCallSidToDialLease: async (_tx, params) => {
      const existing = campaignStates.get(params.campaignId);
      campaignStates.set(params.campaignId, {
        active_hitl_call_sid: params.callSid,
        hitl_dial_lease_token: params.leaseToken,
        hitl_dial_expires_at: existing?.hitl_dial_expires_at ?? null,
        spec_json: existing?.spec_json ?? null,
      });
      return true;
    },
    releaseDialLease: async (_tx, params) => {
      activeDialLeases.delete(params.campaignId);
      const existing = campaignStates.get(params.campaignId);
      if (existing) {
        campaignStates.set(params.campaignId, {
          ...existing,
          active_hitl_call_sid: null,
          hitl_dial_lease_token: null,
        });
      }
      return true;
    },
    narrowMissingKeys: async () => {},
  };
  const timerRepo: TimerRepo = {
    schedule: async () => {},
    claimDueTimers: async (): Promise<readonly ScheduledTimerRow[]> => [],
    markFired: async () => true,
    releaseClaim: async () => true,
    cancelByCampaign: async () => {},
    cancelByType: async () => {},
    cancelByCall: async () => {},
    cancelByCallAndType: async () => {},
  };

  const { hitlDialRepo } = createInMemoryHitlDialRepo();

  return { db, hitlRepo, hitlDialRepo, timerRepo, rows };
}

export function createMockCoordinator(): HitlCoordinatorPort & {
  readonly events: CoordinatorEvent[];
  readonly appliedFacts: Array<{ campaignId: string; facts: Record<string, unknown> }>;
  readonly checkpoints: Array<{
    campaignId: string;
    targetCallId: string;
    missingFactKeys: readonly string[];
  }>;
} {
  const events: CoordinatorEvent[] = [];
  const appliedFacts: Array<{ campaignId: string; facts: Record<string, unknown> }> = [];
  const checkpoints: Array<{
    campaignId: string;
    targetCallId: string;
    missingFactKeys: readonly string[];
  }> = [];

  return {
    events,
    appliedFacts,
    checkpoints,
    emitEvent: async (event) => {
      events.push(event);
    },
    applyVerifiedUserFacts: async (campaignId, facts) => {
      appliedFacts.push({ campaignId, facts });
    },
    checkpointAwaitingUserInfo: async (params) => {
      checkpoints.push(params);
    },
  };
}

export function createHitlService(
  clock: FakeClock,
  dependencies: ReturnType<typeof createInMemoryHitlDeps>,
  twilio: ReturnType<typeof createMockTwilio>,
  coordinator: ReturnType<typeof createMockCoordinator>,
): HitlEscalatorService {
  return new HitlEscalatorService({
    clock,
    db: dependencies.db,
    hitlRepo: dependencies.hitlRepo,
    hitlDialRepo: dependencies.hitlDialRepo,
    timerRepo: dependencies.timerRepo,
    twilio,
    coordinator,
    logger: createMockLogger(),
    fromNumber: '+15550001111',
    twimlBaseUrl: 'https://example.test',
    statusCallbackUrl: 'https://example.test/status',
  });
}
