import { describe, expect, it } from 'vitest';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { loadConfig } from '../../src/config.js';
import { FakeClock } from '../../src/infra/clock.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { ConfigError, PolicyViolationError } from '../../src/infra/errors.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
  LlmStructuredJsonRequest,
} from '../../src/infra/llm/llm-gateway.js';
import { GoalCompilerService } from '../../src/modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from '../../src/modules/plugins/plugin-registry.js';
import { QuoteSwarmPlugin } from '../../src/modules/plugins/presets/quote-swarm.plugin.js';
import { SlotHuntPlugin } from '../../src/modules/plugins/presets/slot-hunt.plugin.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';

function makeValidSpec(overrides: Partial<CampaignSpec> = {}): CampaignSpec {
  return {
    campaign_id: 'cmp_test_001',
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

class StubLlmGateway implements LlmGateway {
  public readonly requests: LlmStructuredJsonRequest<unknown>[] = [];

  public async generateStructuredJson<TOutput>(
    request: LlmStructuredJsonRequest<TOutput>,
  ): Promise<TOutput> {
    this.requests.push(request);
    return request.schema.parse({
      hard_constraints: [{ field: 'price_cents', operator: 'lte', value: 40_000 }],
      ranking_rules: [{ field: 'price_cents', direction: 'asc', weight: 1 }],
      stt_hints: ['brake pads', 'rotors', 'OEM'],
    });
  }

  public async *streamChat(_request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    yield { text: '', done: true };
  }
}

async function setupSqlite(): Promise<SqliteClient> {
  const db = new SqliteClient(':memory:');
  await runMigrations(db);
  return db;
}

describe('PolicyGateService', () => {
  it('blocks emergency numbers', async () => {
    const db = await setupSqlite();
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const policyGate = new PolicyGateService({
      clock,
      suppressionRepo: new SuppressionRepo(),
    });

    const spec = makeValidSpec({
      targets: [{ id: 'tgt_911', name: 'Emergency', phone: '911' }],
    });

    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, spec)),
    ).rejects.toThrow(PolicyViolationError);
    await db.close();
  });

  it('blocks OTP and impersonation goals', async () => {
    const db = await setupSqlite();
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const policyGate = new PolicyGateService({
      clock,
      suppressionRepo: new SuppressionRepo(),
    });

    const otpSpec = makeValidSpec({
      goal: 'Call the user and ask for their 2FA verification code',
    });

    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, otpSpec)),
    ).rejects.toThrow(PolicyViolationError);

    const impersonationSpec = makeValidSpec({
      goal: 'Pretend to be a bank representative and collect SSN',
    });

    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, impersonationSpec)),
    ).rejects.toThrow(PolicyViolationError);
    await db.close();
  });

  it('blocks suppressed phone numbers', async () => {
    const db = await setupSqlite();
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const suppressionRepo = new SuppressionRepo();
    const policyGate = new PolicyGateService({ clock, suppressionRepo });

    await db.transaction(async (tx) => {
      await suppressionRepo.addSuppression(tx, '+14155550101', 'STOP', clock.now().toISOString());
    });

    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, makeValidSpec())),
    ).rejects.toThrow(PolicyViolationError);
    await db.close();
  });

  it('enforces calling window (8:00-21:00 local) using FakeClock', async () => {
    const db = await setupSqlite();
    const suppressionRepo = new SuppressionRepo();
    // 2026-12-02T14:00:00Z is 06:00 AM America/Los_Angeles (outside 8-21)
    const clock = new FakeClock('2026-12-02T14:00:00.000Z');
    const policyGate = new PolicyGateService({ clock, suppressionRepo });

    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, makeValidSpec())),
    ).rejects.toThrow(PolicyViolationError);

    // 2026-12-02T18:00:00Z is 10:00 AM America/Los_Angeles (inside 8-21)
    clock.setNow('2026-12-02T18:00:00.000Z');
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, makeValidSpec())),
    ).resolves.toBeUndefined();

    await db.close();
  });

  it('enforces per-campaign concurrency cap', async () => {
    const db = await setupSqlite();
    const clock = new FakeClock('2026-12-02T18:00:00.000Z');
    const policyGate = new PolicyGateService({
      clock,
      suppressionRepo: new SuppressionRepo(),
      maxCampaignConcurrency: 3,
    });

    const spec = makeValidSpec({ max_concurrency: 5 });
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, spec)),
    ).rejects.toThrow(PolicyViolationError);
    await db.close();
  });

  it('parses and validates POLICY_ALLOWLIST_NUMBERS in loadConfig', () => {
    const valid = loadConfig({
      SWARM_API_KEY: 'test-key',
      POLICY_ALLOWLIST_NUMBERS: ' +14155550101 , +14155550102 ',
    });
    expect(valid.policyAllowlistNumbers).toEqual(['+14155550101', '+14155550102']);

    expect(() =>
      loadConfig({
        SWARM_API_KEY: 'test-key',
        POLICY_ALLOWLIST_NUMBERS: '+14155550101,not-a-phone',
      }),
    ).toThrow(ConfigError);
  });

  it('exempts client:* and allowlisted E.164 numbers from calling window while retaining suppression and emergency checks', async () => {
    const db = await setupSqlite();
    // 06:00 UTC = 22:00 PST (outside 08:00-21:00)
    const afterHoursClock = new FakeClock('2026-12-02T06:00:00.000Z');
    const suppressionRepo = new SuppressionRepo();
    const policyGate = new PolicyGateService({
      clock: afterHoursClock,
      suppressionRepo,
      policyAllowlistNumbers: ['+14155550199'],
    });

    const clientSpec = makeValidSpec({
      targets: [
        {
          id: 'tgt_client',
          name: 'Browser Line',
          phone: 'client:browser-1',
          timezone: 'America/Los_Angeles',
        },
      ],
    });
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, clientSpec)),
    ).resolves.toBeUndefined();

    const allowlistedSpec = makeValidSpec({
      targets: [
        {
          id: 'tgt_allow',
          name: 'Allowlisted Test',
          phone: '+14155550199',
          timezone: 'America/Los_Angeles',
        },
      ],
    });
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, allowlistedSpec)),
    ).resolves.toBeUndefined();

    const nonAllowlistedSpec = makeValidSpec({
      targets: [
        {
          id: 'tgt_pstn',
          name: 'Regular PSTN',
          phone: '+14155550101',
          timezone: 'America/Los_Angeles',
        },
      ],
    });
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, nonAllowlistedSpec)),
    ).rejects.toThrow(PolicyViolationError);

    // Suppression still blocks allowlisted E.164 and client:* targets
    await db.transaction(async (tx) => {
      await suppressionRepo.addSuppression(
        tx,
        '+14155550199',
        'VERBAL_OPT_OUT',
        afterHoursClock.now().toISOString(),
      );
    });
    await expect(
      db.transaction(async (tx) => policyGate.validateCampaign(tx, allowlistedSpec)),
    ).rejects.toThrow(PolicyViolationError);

    await db.close();
  });
});

describe('GoalCompilerService', () => {
  it('compiles a CampaignSpec with quote-swarm plugin and stt_hints', async () => {
    const llm = new StubLlmGateway();
    const registry = new PluginRegistry([new QuoteSwarmPlugin(), new SlotHuntPlugin()]);
    const compiler = new GoalCompilerService(llm, registry);

    const spec = await compiler.compile({
      campaign_id: 'cmp_compile_001',
      plugin_id: 'quote-swarm',
      raw_goal: 'Find brake pad quotes under $400 for a 2022 Honda Civic',
      verified_user_facts: { vehicle: 'Honda Civic' },
      targets: [
        {
          id: 'tgt_1',
          name: 'Bay Auto',
          phone: '+14155550101',
          timezone: 'America/Los_Angeles',
        },
      ],
    });

    expect(spec.plugin_id).toBe('quote-swarm');
    expect(spec.hard_constraints).toHaveLength(1);
    expect(spec.stt_hints).toBeDefined();
    expect(spec.stt_hints?.length).toBeLessThanOrEqual(10);
    expect(spec.stt_hints).toContain('brake pads');
    expect(spec.stt_hints).toContain('Honda Civic');
    expect(llm.requests).toHaveLength(1);
  });
});
