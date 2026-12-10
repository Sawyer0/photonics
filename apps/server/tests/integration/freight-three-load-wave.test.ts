import { describe, expect, it } from 'vitest';
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CampaignSpec,
} from '@swarm-voice/contracts';
import { detectFreightException } from '../../src/modules/call-actor/freight-exception-detector.js';
import { FreightSwarmPlugin } from '../../src/modules/plugins/presets/freight-swarm.plugin.js';
import { buildShipperSms } from '../../src/modules/channel-router/shipper-notifier.js';

const NOW = '2026-12-10T12:00:00.000Z';
const SCHEDULED_ETA = '2026-12-10T18:00:00.000Z';
const SHIPPER_PHONE = '+15559876543';

interface LoadFixture {
  readonly loadId: string;
  readonly milestone: 'pre_pickup' | 'at_pickup' | 'in_transit' | 'at_delivery';
  readonly facts: Record<string, unknown>;
  readonly driverLine: string;
  readonly expectedStatus: 'GREEN' | 'YELLOW' | 'RED';
  readonly expectedScore: number;
}

const LOADS: readonly LoadFixture[] = [
  {
    loadId: '1042',
    milestone: 'in_transit',
    facts: {
      milestone: 'in_transit',
      current_city: 'Denver',
      eta_iso: '2026-12-10T19:00:00.000Z',
      load_status: 'RED',
      escalation_reason: 'breakdown',
    },
    driverLine: 'I blew a tire on the shoulder',
    expectedStatus: 'RED',
    expectedScore: 0,
  },
  {
    loadId: '2048',
    milestone: 'at_pickup',
    facts: { milestone: 'at_pickup', eta_iso: '2026-12-10T17:00:00.000Z' },
    driverLine: 'All good, no breakdown, trailer is loaded',
    expectedStatus: 'GREEN',
    expectedScore: 100,
  },
  {
    loadId: '3096',
    milestone: 'in_transit',
    facts: {
      milestone: 'in_transit',
      current_city: 'Aurora',
      eta_iso: '2026-12-10T20:00:00.000Z',
    },
    driverLine: 'I am sitting in detention at the dock',
    expectedStatus: 'YELLOW',
    expectedScore: 50,
  },
];

function buildSpec(load: LoadFixture): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: `cmp_${load.loadId}`,
    plugin_id: 'freight-swarm',
    goal: `Check in on Load ${load.loadId}`,
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: { user_phone: '+15559990000' },
    targets: [
      {
        id: `driver_${load.loadId}`,
        name: `Driver ${load.loadId}`,
        phone: '+15551234567',
        metadata: {
          load_id: load.loadId,
          milestone: load.milestone,
          shipper_phone: SHIPPER_PHONE,
          scheduled_eta: SCHEDULED_ETA,
        },
      },
    ],
  });
}

describe('3-load freight dispatch wave', () => {
  const plugin = new FreightSwarmPlugin();

  it('projects each load independently instead of sharing one winner', () => {
    for (const load of LOADS) {
      const spec = buildSpec(load);
      const target = spec.targets[0];
      if (target === undefined) {
        throw new Error('fixture must have a target');
      }
      expect(plugin.validateTarget(target)).toBeNull();

      const checkpoint = CallCheckpointSchema.parse({
        target_call_id: `cmp_${load.loadId}:driver_${load.loadId}`,
        campaign_id: spec.campaign_id,
        target_id: target.id,
        target_name: target.name,
        target_phone: target.phone,
        status: 'IN_PROGRESS',
        counterparty_type: 'HUMAN',
        attempt_count: 1,
        last_blackboard_version: 1,
        facts: load.facts,
        resume_anchor: null,
        callback_at: null,
        updated_at: NOW,
      });
      const blackboard = SharedBlackboardSchema.parse({
        campaign_id: spec.campaign_id,
        status: 'ACTIVE',
        blackboard_version: 1,
        directive: 'CONTINUE',
        best_candidate: null,
        lock_state: { status: 'UNLOCKED' },
        verified_user_facts: {},
        active_call_count: 1,
        updated_at: NOW,
      });

      const evaluation = plugin.evaluateCandidate(spec, checkpoint, blackboard);
      expect(evaluation.score, load.loadId).toBe(load.expectedScore);
      expect(evaluation.eligible, load.loadId).toBe(load.expectedStatus !== 'RED');
    }
  });

  it('detects exceptions per load without cross-contaminating negations', () => {
    for (const load of LOADS) {
      const detected = detectFreightException([
        { role: 'user', content: load.driverLine },
      ]);
      if (load.expectedStatus === 'RED') {
        expect(detected?.category, load.loadId).toBe('breakdown');
      } else if (load.loadId === '3096') {
        expect(detected?.category, load.loadId).toBe('detention');
      } else {
        expect(detected, load.loadId).toBeNull();
      }
    }
  });

  it('never sends an invented ETA for the RED load', () => {
    for (const load of LOADS) {
      const etaIso =
        typeof load.facts['eta_iso'] === 'string' ? load.facts['eta_iso'] : undefined;
      const body = buildShipperSms({
        loadId: load.loadId,
        loadStatus: load.expectedStatus,
        ...(etaIso !== undefined ? { etaIso } : {}),
      });
      if (load.expectedStatus === 'RED') {
        expect(body).toBe(`Update pending from dispatch on Load ${load.loadId}.`);
        expect(body).not.toContain('2026-12-10T');
      } else {
        expect(body).toContain(etaIso ?? '');
      }
    }
  });
});
