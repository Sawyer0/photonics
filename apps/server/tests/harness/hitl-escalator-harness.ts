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
import type {
  ScheduledTimerRow,
  TimerRepo,
} from '../../src/infra/db/repositories/timer.repo.js';
import { createLogger, type Logger } from '../../src/infra/logger.js';
import type { TwilioGateway } from '../../src/infra/twilio/twilio-gateway.js';
import type { HitlCoordinatorPort } from '../../src/modules/hitl-escalator/hitl-escalator-contracts.js';
import { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';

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
    bridgeUserTakeover: async () => ({ callSid: 'CA_BRIDGE' }),
    disconnectParticipant: async () => {},
    dialUserHitl: async () => {
      calls.dialUserHitl += 1;
      return { callSid: `CA_USER_${String(calls.dialUserHitl)}` };
    },
    cancelCall: async (callSid) => {
      calls.cancelCall.push(callSid);
    },
    sendSms: async (options) => {
      calls.sendSms.push({ to: options.to, body: options.body });
      return { messageSid: 'SM_1' };
    },
    mintVoiceToken: async () => 'tok',
  };
}

export function createInMemoryHitlDeps(): {
  readonly db: DbClient;
  readonly hitlRepo: HitlRepo;
  readonly timerRepo: TimerRepo;
  readonly rows: Map<string, HitlEscalationRow>;
} {
  const rows = new Map<string, HitlEscalationRow>();
  const transaction: DbTransaction = {
    dialect: 'sqlite',
    query: async <TRow extends Record<string, unknown>>(): Promise<readonly TRow[]> => [],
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
          && ['PENDING', 'RINGING', 'SMS_SENT'].includes(existing.status)
        ) {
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
        (r) => r.campaign_id === campaignId && r.status === 'OPEN',
      ),
    listWaiters: async () => [],
    claimDialLease: async (_tx, params) => {
      if (activeDialLeases.has(params.campaignId)) {
        return false;
      }
      activeDialLeases.add(params.campaignId);
      return true;
    },
    attachCallSidToDialLease: async () => true,
    releaseDialLease: async (_tx, params) => {
      activeDialLeases.delete(params.campaignId);
      return true;
    },
  };
  const timerRepo: TimerRepo = {
    schedule: async () => {},
    claimDueTimers: async (): Promise<readonly ScheduledTimerRow[]> => [],
    markFired: async () => true,
    releaseClaim: async () => true,
    cancelByCampaign: async () => {},
    cancelByType: async () => {},
    cancelByCall: async () => {},
  };

  return { db, hitlRepo, timerRepo, rows };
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
    timerRepo: dependencies.timerRepo,
    twilio,
    coordinator,
    logger: createMockLogger(),
    fromNumber: '+15550001111',
    twimlBaseUrl: 'https://example.test',
    statusCallbackUrl: 'https://example.test/status',
  });
}
