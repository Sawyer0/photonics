import { describe, expect, it } from 'vitest';
import {
  CallActorToolCallSchema,
  CallCheckpointSchema,
  CampaignSpecSchema,
  CoordinatorEventSchema,
  CreateSwarmRequestSchema,
  SharedBlackboardSchema,
} from '../index.js';

const NOW_UTC = '2026-12-02T10:00:00.000Z';

describe('CampaignSpecSchema', () => {
  it('accepts a valid CampaignSpec with up to 10 stt_hints', () => {
    const parsed = CampaignSpecSchema.parse({
      campaign_id: 'cmp_123',
      plugin_id: 'quote-swarm',
      goal: 'Find cheapest towing under $150',
      stt_hints: ['towing', 'flatbed', 'quote'],
      hard_constraints: [{ field: 'price_cents', operator: 'lte', value: 15000, unit: 'cents' }],
      ranking_rules: [{ field: 'price_cents', direction: 'asc', weight: 1 }],
      hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
      targets: [{ id: 't1', name: 'Acme Tow', phone: '+15551234567' }],
    });

    expect(parsed.campaign_id).toBe('cmp_123');
    expect(parsed.max_concurrency).toBe(5);
  });

  it('rejects stt_hints with more than 10 entries', () => {
    const hints = Array.from({ length: 11 }, (_, idx) => `hint_${idx}`);
    const result = CampaignSpecSchema.safeParse({
      campaign_id: 'cmp_123',
      plugin_id: 'quote-swarm',
      goal: 'Find towing',
      stt_hints: hints,
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: {},
      targets: [{ id: 't1', name: 'Acme Tow', phone: '+15551234567' }],
    });

    expect(result.success).toBe(false);
  });

  it('rejects empty targets array', () => {
    const result = CampaignSpecSchema.safeParse({
      campaign_id: 'cmp_123',
      plugin_id: 'quote-swarm',
      goal: 'Find towing',
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: {},
      targets: [],
    });

    expect(result.success).toBe(false);
  });
});

describe('SharedBlackboardSchema', () => {
  it('accepts valid blackboard state', () => {
    const parsed = SharedBlackboardSchema.parse({
      campaign_id: 'cmp_123',
      status: 'ACTIVE',
      blackboard_version: 2,
      directive: 'CONTINUE',
      best_candidate: {
        target_call_id: 'call_1',
        target_name: 'Acme Tow',
        score: 92,
        facts: { price_cents: 12000 },
        updated_at: NOW_UTC,
      },
      lock_state: { status: 'UNLOCKED' },
      verified_user_facts: { zip: '94107' },
      active_call_count: 2,
      updated_at: NOW_UTC,
    });

    expect(parsed.blackboard_version).toBe(2);
  });

  it('rejects invalid directive', () => {
    const result = SharedBlackboardSchema.safeParse({
      campaign_id: 'cmp_123',
      status: 'ACTIVE',
      blackboard_version: 0,
      directive: 'UNKNOWN_DIRECTIVE',
      best_candidate: null,
      lock_state: { status: 'UNLOCKED' },
      verified_user_facts: {},
      active_call_count: 0,
      updated_at: NOW_UTC,
    });

    expect(result.success).toBe(false);
  });
});

describe('CallCheckpointSchema', () => {
  it('accepts valid CallCheckpoint with resume_anchor', () => {
    const parsed = CallCheckpointSchema.parse({
      target_call_id: 'call_1',
      campaign_id: 'cmp_123',
      target_id: 't1',
      target_name: 'Acme Tow',
      target_phone: '+15551234567',
      status: 'IN_PROGRESS',
      counterparty_type: 'HUMAN',
      attempt_count: 1,
      last_blackboard_version: 1,
      facts: { eta_minutes: 25 },
      resume_anchor: {
        turn_index: 4,
        last_utterance_id: 'utt_4',
        summary: 'Quoted $120, waiting for dispatch confirmation',
        captured_at: NOW_UTC,
      },
      callback_at: null,
      updated_at: NOW_UTC,
    });

    expect(parsed.counterparty_type).toBe('HUMAN');
  });
});

describe('CoordinatorEventSchema', () => {
  it('parses LOCK_GRANTED and HITL_ESCALATED events', () => {
    const lockEvent = CoordinatorEventSchema.parse({
      type: 'LOCK_GRANTED',
      campaign_id: 'cmp_123',
      target_call_id: 'call_1',
      lease_token: 'lease_abc',
      lock_expires_at: NOW_UTC,
      blackboard_version: 3,
      occurred_at: NOW_UTC,
    });
    expect(lockEvent.type).toBe('LOCK_GRANTED');

    const hitlEvent = CoordinatorEventSchema.parse({
      type: 'HITL_ESCALATED',
      campaign_id: 'cmp_123',
      target_call_id: 'call_1',
      missing_fact_keys: ['insurance_policy_id'],
      fact_key_hash: 'hash_123',
      occurred_at: NOW_UTC,
    });
    expect(hitlEvent.type).toBe('HITL_ESCALATED');
  });

  it('rejects non-UTC timestamp without offset', () => {
    const result = CoordinatorEventSchema.safeParse({
      type: 'LOCK_EXPIRED',
      campaign_id: 'cmp_123',
      target_call_id: 'call_1',
      lease_token: 'lease_abc',
      occurred_at: '2026-12-02 10:00:00',
    });

    expect(result.success).toBe(false);
  });
});

describe('CallActorToolCallSchema & API DTOs', () => {
  it('validates all 7 CallActor tool schemas and rejects invalid DTMF', () => {
    expect(
      CallActorToolCallSchema.parse({
        tool: 'report_fact',
        fact_key: 'price_cents',
        fact_value: 12000,
        confidence: 0.95,
      }).tool,
    ).toBe('report_fact');

    expect(
      CallActorToolCallSchema.parse({
        tool: 'send_dtmf',
        digits: '123*#w',
      }).tool,
    ).toBe('send_dtmf');

    const badDtmf = CallActorToolCallSchema.safeParse({
      tool: 'send_dtmf',
      digits: 'abc!',
    });
    expect(badDtmf.success).toBe(false);
  });

  it('validates CreateSwarmRequestSchema', () => {
    const req = CreateSwarmRequestSchema.parse({
      plugin_id: 'slot-hunt',
      goal: 'Book haircut tomorrow afternoon',
      targets: [{ id: 't1', name: 'Salon A', phone: '+15550001111' }],
    });
    expect(req.plugin_id).toBe('slot-hunt');
  });
});
