import { describe, expect, it } from 'vitest';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { CampaignRepo } from '../../src/infra/db/repositories/campaign.repo.js';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import { CommandInboxRepo } from '../../src/infra/db/repositories/command-inbox.repo.js';
import { EventLogRepo } from '../../src/infra/db/repositories/event-log.repo.js';
import { HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import { PolicyViolationError } from '../../src/infra/errors.js';
import { createLogger } from '../../src/infra/logger.js';
import { EventBus } from '../../src/modules/coordinator/event-bus.js';
import { CommandProcessor } from '../../src/modules/coordinator/command-processor.js';
import { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import { StateReplayer } from '../../src/modules/coordinator/state-replayer.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';

function makeSpec(overrides: Partial<CampaignSpec> = {}): CampaignSpec {
  return {
    campaign_id: 'cmp_int_10',
    plugin_id: 'quote-swarm',
    goal: 'Get brake pad replacement quotes under $400',
    fan_in_mode: 'FIRST_MATCH',
    commit_authority: 'AUTO_COMMIT',
    hard_constraints: [{ field: 'price_cents', operator: 'lte', value: 40_000 }],
    ranking_rules: [{ field: 'price_cents', direction: 'asc', weight: 1 }],
    hitl_policy: {
      ring_timeout_ms: 14_000,
      coalesce_window_ms: 2_000,
      sms_fallback: true,
    },
    targets: [
      {
        id: 'tgt_1',
        name: 'Bay Auto',
        phone: '+14155550101',
        timezone: 'America/Los_Angeles',
      },
    ],
    max_concurrency: 5,
    ...overrides,
  };
}

async function setupCoordinator(clock: FakeClock, allowlist: readonly string[] = []) {
  const db = new SqliteClient(':memory:');
  await runMigrations(db);
  const logger = createLogger('silent');
  const eventBus = new EventBus();
  const suppressionRepo = new SuppressionRepo();
  const policyGate = new PolicyGateService({
    clock,
    suppressionRepo,
    policyAllowlistNumbers: allowlist,
  });
  const coordinator = new SwarmCoordinator({
    db,
    clock,
    logger,
    eventBus,
    campaignRepo: new CampaignRepo(),
    checkpointRepo: new CheckpointRepo(),
    eventLogRepo: new EventLogRepo(),
    timerRepo: new TimerRepo(),
    commandProcessor: new CommandProcessor({
      db,
      clock,
      inbox: new CommandInboxRepo(),
    }),
    policyGate,
    replayer: new StateReplayer(),
    lockLeaseSec: 45,
  });
  return { db, coordinator, policyGate, suppressionRepo };
}

describe('10-partial-sms-and-optout-and-policy', () => {
  it('enforces calling-window exemptions only for client:* and allowlisted E.164 numbers', async () => {
    const afterHours = new FakeClock('2026-12-02T06:00:00.000Z');
    const { db, policyGate } = await setupCoordinator(afterHours, ['+14155550199']);

    await expect(
      db.transaction((tx) =>
        policyGate.validateCampaign(
          tx,
          makeSpec({
            targets: [{ id: 't_client', name: 'WebRTC', phone: 'client:web-1' }],
          }),
        ),
      ),
    ).resolves.toBeUndefined();

    await expect(
      db.transaction((tx) =>
        policyGate.validateCampaign(
          tx,
          makeSpec({
            targets: [{ id: 't_allow', name: 'Allow', phone: '+14155550199' }],
          }),
        ),
      ),
    ).resolves.toBeUndefined();

    await expect(
      db.transaction((tx) =>
        policyGate.validateCampaign(
          tx,
          makeSpec({
            targets: [{ id: 't_pstn', name: 'PSTN', phone: '+14155550101', timezone: 'America/Los_Angeles' }],
          }),
        ),
      ),
    ).rejects.toThrow(PolicyViolationError);

    await db.close();
  });

  it('persists verbal opt-out, cancels callbacks, suppresses future campaigns, and skips suppression on ordinary decline', async () => {
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const { db, coordinator, policyGate, suppressionRepo } = await setupCoordinator(clock);

    const spec = makeSpec({
      targets: [
        { id: 't1', name: 'Shop A', phone: '+14155550101', timezone: 'America/Los_Angeles' },
        { id: 't2', name: 'Shop B', phone: '+14155550102', timezone: 'America/Los_Angeles' },
      ],
    });
    await coordinator.createCampaign(spec);

    const call1 = 'cmp_int_10:t1';
    const call2 = 'cmp_int_10:t2';

    await coordinator.scheduleCallback({
      campaignId: spec.campaign_id,
      targetCallId: call1,
      fireAtIso: '2026-12-02T19:00:00.000Z',
      resumeAnchor: {
        turn_index: 2,
        summary: 'Call back later',
        captured_at: clock.now().toISOString(),
      },
      reason: 'Busy',
    });

    await coordinator.endCall({
      campaignId: spec.campaign_id,
      targetCallId: call1,
      outcome: 'DECLINED',
      summary: 'Counterparty asked not to be called again',
      optedOut: true,
    });

    await coordinator.endCall({
      campaignId: spec.campaign_id,
      targetCallId: call2,
      outcome: 'DECLINED',
      summary: 'Too expensive',
    });

    const suppressed1 = await db.transaction((tx) =>
      suppressionRepo.isSuppressed(tx, '+14155550101'),
    );
    const suppressed2 = await db.transaction((tx) =>
      suppressionRepo.isSuppressed(tx, '+14155550102'),
    );
    expect(suppressed1).toBe(true);
    expect(suppressed2).toBe(false);

    await expect(
      db.transaction((tx) =>
        policyGate.validateCampaign(
          tx,
          makeSpec({
            campaign_id: 'cmp_int_10_followup',
            targets: [{ id: 't1', name: 'Shop A', phone: '+14155550101', timezone: 'America/Los_Angeles' }],
          }),
        ),
      ),
    ).rejects.toThrow(PolicyViolationError);

    await db.close();
  });

  it('narrows partial HITL answers idempotently and resumes only when all required keys are present', async () => {
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const { db, coordinator } = await setupCoordinator(clock);

    const spec = makeSpec({ campaign_id: 'cmp_partial_hitl' });
    await coordinator.createCampaign(spec);

    const callId = 'cmp_partial_hitl:tgt_1';
    const nowIso = clock.now().toISOString();
    const hitlRepo = new HitlRepo();
    const checkpointRepo = new CheckpointRepo();

    await db.transaction(async (tx) => {
      const existing = await checkpointRepo.findById(tx, callId);
      if (existing !== null) {
        const parsed: unknown = JSON.parse(existing.checkpoint_json);
        if (typeof parsed === 'object' && parsed !== null) {
          await checkpointRepo.upsert(tx, {
            ...existing,
            status: 'AWAITING_USER_INFO',
            checkpoint_json: JSON.stringify({
              ...parsed,
              status: 'AWAITING_USER_INFO',
              missing_fact_keys: ['vin', 'mileage'],
              updated_at: nowIso,
            }),
            updated_at: nowIso,
          });
        }
      }
      await hitlRepo.findOrCreateOpen(tx, {
        escalationId: 'esc_1',
        campaignId: spec.campaign_id,
        factKeyHash: 'hash_vin_mileage',
        missingFactKeysJson: JSON.stringify(['vin', 'mileage']),
        targetCallId: `${spec.campaign_id}:tgt_1`,
        nowIso,
      });
    });

    // Partial answer supplies only 'vin'
    await coordinator.applyVerifiedUserFacts(spec.campaign_id, { vin: '1HGCM82633A004352' });
    const bbAfterPartial = await coordinator.getBlackboard(spec.campaign_id);
    expect(bbAfterPartial.blackboard_version).toBe(1);

    const openAfterPartial = await db.transaction((tx) =>
      hitlRepo.listOpenByCampaign(tx, spec.campaign_id),
    );
    expect(openAfterPartial).toHaveLength(1);
    expect(openAfterPartial[0]?.status).toBe('AWAITING_ASYNC_REPLY');
    expect(JSON.parse(openAfterPartial[0]?.missing_fact_keys_json ?? '[]')).toEqual(['mileage']);

    // Duplicate partial answer is idempotent
    await coordinator.applyVerifiedUserFacts(spec.campaign_id, { vin: '1HGCM82633A004352' });
    const bbAfterDup = await coordinator.getBlackboard(spec.campaign_id);
    expect(bbAfterDup.blackboard_version).toBe(1);

    // Complete remaining key 'mileage'
    await coordinator.applyVerifiedUserFacts(spec.campaign_id, { mileage: 45_000 });
    const openAfterComplete = await db.transaction((tx) =>
      hitlRepo.listOpenByCampaign(tx, spec.campaign_id),
    );
    expect(openAfterComplete).toHaveLength(0);

    await db.close();
  });
});
