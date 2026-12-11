import { describe, expect, it } from 'vitest';
import { createCoordinatorRuntime } from '../../src/bootstrap/coordinator-runtime.js';
import { createServerRuntime } from '../../src/bootstrap/server-runtime.js';
import { loadConfig } from '../../src/config.js';
import { createTestHarness } from '../harness/test-harness.js';

describe('server bootstrap composition', () => {
  it('uses the injected database and clock to build the coordinator runtime', async () => {
    const harness = await createTestHarness('2026-12-02T12:00:00.000Z');
    try {
      const { coordinator } = createCoordinatorRuntime({
        db: harness.db,
        clock: harness.clock,
        logger: harness.logger,
        eventBus: harness.eventBus,
        lockLeaseSec: 45,
      });

      await coordinator.createCampaign({
        campaign_id: 'bootstrap_test',
        plugin_id: 'quote-swarm',
        goal: 'Get a quote',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: {
          ring_timeout_ms: 14000,sms_fallback: true,
        },
        targets: [{ id: 'target_1', name: 'Shop', phone: '+15550001111' }],
        max_concurrency: 1,
        fan_in_mode: 'FIRST_MATCH',
        commit_authority: 'AUTO_COMMIT',
      });

      const rows = await harness.db.query<{ created_at: string }>(
        'SELECT created_at FROM campaigns WHERE campaign_id = $1',
        ['bootstrap_test'],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.created_at).toBe('2026-12-02T12:00:00.000Z');
    } finally {
      await harness.close();
    }
  });

  it('defaults outbound SMS on and parses the suppression flag', () => {
    const base = { SWARM_API_KEY: 'test-key' };
    expect(loadConfig(base).OUTBOUND_SMS_ENABLED).toBe(true);
    expect(
      loadConfig({ ...base, OUTBOUND_SMS_ENABLED: 'false' }).OUTBOUND_SMS_ENABLED,
    ).toBe(false);
  });

  it('rejects a malformed OPENAI_BASE_URL at startup', () => {
    expect(() =>
      loadConfig({ SWARM_API_KEY: 'test-key', OPENAI_BASE_URL: 'not-a-url' }),
    ).toThrow(/OPENAI_BASE_URL/u);
  });

  it('rejects a non-E.164 number in the caller-ID pool', () => {
    expect(() =>
      loadConfig({ SWARM_API_KEY: 'test-key', TWILIO_NUMBER_POOL: '555-1234' }),
    ).toThrow(/TWILIO_NUMBER_POOL/u);
  });

  it('rejects startup when required Twilio credentials are missing', async () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
    });

    await expect(createServerRuntime(config)).rejects.toThrow(
      'TWILIO_ACCOUNT_SID is required to start the server',
    );
  });
});
