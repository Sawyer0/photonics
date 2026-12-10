import { describe, expect, it } from 'vitest';
import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CampaignSpec,
} from '@swarm-voice/contracts';
import {
  evaluateLoadStatus,
  FreightSwarmPlugin,
  resolveScheduledEta,
} from '../../src/modules/plugins/presets/freight-swarm.plugin.js';

const NOW = '2026-12-10T12:00:00.000Z';
const SCHEDULED_ETA = '2026-12-10T18:00:00.000Z';

function buildSpec(metadata: Record<string, unknown> = {}): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: 'cmp_freight',
    plugin_id: 'freight-swarm',
    goal: 'Check in on Load 1042',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {},
    targets: [
      {
        id: 'driver_1',
        name: 'Driver Mike',
        phone: '+15551234567',
        metadata: {
          load_id: '1042',
          milestone: 'in_transit',
          shipper_phone: '+15559876543',
          scheduled_eta: SCHEDULED_ETA,
          ...metadata,
        },
      },
    ],
  });
}

function buildCheckpoint(facts: Record<string, unknown>): CallCheckpoint {
  return CallCheckpointSchema.parse({
    target_call_id: 'cmp_freight:driver_1',
    campaign_id: 'cmp_freight',
    target_id: 'driver_1',
    target_name: 'Driver Mike',
    target_phone: '+15551234567',
    status: 'IN_PROGRESS',
    counterparty_type: 'HUMAN',
    attempt_count: 1,
    last_blackboard_version: 1,
    facts,
    resume_anchor: null,
    callback_at: null,
    updated_at: NOW,
  });
}

function buildBlackboard() {
  return SharedBlackboardSchema.parse({
    campaign_id: 'cmp_freight',
    status: 'ACTIVE',
    blackboard_version: 1,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: NOW,
  });
}

function firstTarget(spec: CampaignSpec) {
  const target = spec.targets[0];
  if (target === undefined) {
    throw new Error('test spec must have a target');
  }
  return target;
}

describe('FreightSwarmPlugin', () => {
  const plugin = new FreightSwarmPlugin();

  it('compiles freight STT hints and an ETA ranking rule', () => {
    const compiled = plugin.compileGoal({ goal: 'check load', verified_user_facts: {} });
    expect(compiled.stt_hints).toContain('bill of lading');
    expect(compiled.ranking_rules[0]?.field).toBe('eta_iso');
  });

  it('validates required freight target metadata', () => {
    expect(plugin.validateTarget(firstTarget(buildSpec()))).toBeNull();
    expect(
      plugin.validateTarget(firstTarget(buildSpec({ milestone: 'bogus' }))),
    ).toContain('milestone');
    expect(
      plugin.validateTarget(firstTarget(buildSpec({ shipper_phone: '555-1234' }))),
    ).toContain('shipper_phone');
    const target = { ...firstTarget(buildSpec()), metadata: { milestone: 'in_transit' } };
    expect(plugin.validateTarget(target)).toContain('load_id');
  });

  it('accepts simulator endpoints for the demo wave', () => {
    const target = { ...firstTarget(buildSpec()), phone: 'sim:in-transit' };
    expect(plugin.validateTarget(target)).toBeNull();
  });

  it('reads scheduled ETA from target metadata', () => {
    expect(resolveScheduledEta(buildSpec())).toBe(SCHEDULED_ETA);
  });

  it('scores GREEN when the ETA is on time', () => {
    const checkpoint = buildCheckpoint({
      milestone: 'in_transit',
      eta_iso: '2026-12-10T17:00:00.000Z',
    });
    expect(evaluateLoadStatus(checkpoint, SCHEDULED_ETA)).toBe('GREEN');
    const result = plugin.evaluateCandidate(buildSpec(), checkpoint, buildBlackboard());
    expect(result).toEqual({ eligible: true, score: 100, failed_constraints: [] });
  });

  it('scores YELLOW when the ETA slips past the scheduled ETA', () => {
    const checkpoint = buildCheckpoint({
      milestone: 'in_transit',
      eta_iso: '2026-12-10T20:00:00.000Z',
    });
    expect(evaluateLoadStatus(checkpoint, SCHEDULED_ETA)).toBe('YELLOW');
    expect(
      plugin.evaluateCandidate(buildSpec(), checkpoint, buildBlackboard()).score,
    ).toBe(50);
  });

  it('marks an exception RED and ineligible', () => {
    const checkpoint = buildCheckpoint({
      milestone: 'in_transit',
      escalation_reason: 'blown tire',
    });
    const result = plugin.evaluateCandidate(buildSpec(), checkpoint, buildBlackboard());
    expect(result.eligible).toBe(false);
    expect(result.failed_constraints).toEqual(['load_status']);
  });

  it('requires a milestone before a candidate is eligible', () => {
    const result = plugin.evaluateCandidate(
      buildSpec(),
      buildCheckpoint({}),
      buildBlackboard(),
    );
    expect(result.failed_constraints).toEqual(['milestone']);
  });

  it('selects the highest-scoring candidate', () => {
    const candidates = [
      {
        target_call_id: 'a', target_name: 'A', score: 10, facts: {},
        caveats: [], updated_at: NOW,
      },
      {
        target_call_id: 'b', target_name: 'B', score: 90, facts: {},
        caveats: [], updated_at: NOW,
      },
    ];
    expect(plugin.selectBestCandidate(buildSpec(), candidates)?.target_call_id).toBe('b');
    expect(plugin.selectBestCandidate(buildSpec(), [])).toBeNull();
  });
});
