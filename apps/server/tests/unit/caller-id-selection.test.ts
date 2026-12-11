import { describe, expect, it } from 'vitest';
import { CampaignSpecSchema } from '@swarm-voice/contracts';
import { createCoordinatorRuntime } from '../../src/bootstrap/coordinator-runtime.js';
import { selectStickyCallerId } from '../../src/modules/coordinator/caller-id-selection.js';
import { createTestHarness } from '../harness/test-harness.js';

const POOL = ['+15550000002', '+15550000003'] as const;

describe('selectStickyCallerId', () => {
  it('returns undefined for an empty pool', () => {
    expect(selectStickyCallerId([], 'cmp_a')).toBeUndefined();
  });

  it('is sticky per campaign and spreads across campaigns', () => {
    expect(selectStickyCallerId(POOL, 'cmp_a')).toBe(
      selectStickyCallerId(POOL, 'cmp_a'),
    );
    const assigned = new Set(
      ['cmp_a', 'cmp_b', 'cmp_c', 'cmp_d'].map((id) =>
        selectStickyCallerId(POOL, id),
      ),
    );
    expect(assigned.size).toBeGreaterThan(1);
  });
});

describe('campaign caller-ID persistence', () => {
  it('stores the sticky pool number on the campaign spec', async () => {
    const harness = await createTestHarness();
    try {
      const { coordinator } = createCoordinatorRuntime({
        db: harness.db,
        clock: harness.clock,
        logger: harness.logger,
        eventBus: harness.eventBus,
        lockLeaseSec: 45,
        twilioNumberPool: [...POOL],
      });
      const spec = CampaignSpecSchema.parse({
        campaign_id: 'cmp_sticky',
        plugin_id: 'quote-swarm',
        goal: 'Caller ID stickiness',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: {},
        targets: [{ id: 't1', name: 'Shop A', phone: '+14155550101' }],
      });

      const blackboard = await coordinator.createCampaign(spec);
      const stored = await coordinator.getCampaignSpec(blackboard.campaign_id);

      expect(POOL).toContain(stored.twilio_from_number);
      expect(stored.twilio_from_number).toBe(selectStickyCallerId(POOL, 'cmp_sticky'));
    } finally {
      await harness.close();
    }
  });
});
