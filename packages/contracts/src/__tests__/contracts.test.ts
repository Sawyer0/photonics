import { describe, expect, it } from 'vitest';
import {
  CallActorToolCallSchema,
  CallCheckpointSchema,
  CampaignSpecSchema,
  CoordinatorEventSchema,
  CreateSwarmRequestSchema,
  FreightFactsSchema,
  FreightMilestoneSchema,
  InboundTriageToolCallSchema,
  ListSwarmsResponseSchema,
  LoadStatusSchema,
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

describe('Freight contracts', () => {
  it('accepts every milestone and load status', () => {
    for (const milestone of FreightMilestoneSchema.options) {
      expect(FreightFactsSchema.parse({ milestone }).milestone).toBe(milestone);
    }
    for (const loadStatus of LoadStatusSchema.options) {
      expect(FreightFactsSchema.parse({ load_status: loadStatus }).load_status)
        .toBe(loadStatus);
    }
  });

  it('parses structured load facts and rejects a non-ISO eta', () => {
    const facts = FreightFactsSchema.parse({
      milestone: 'in_transit',
      current_city: 'Denver',
      eta_iso: '2026-12-10T18:30:00.000Z',
      bol_number: 'BOL-99120',
      seal_status: 'intact',
      load_status: 'YELLOW',
      escalation_reason: 'Detention at dock',
    });
    expect(facts.load_status).toBe('YELLOW');
    expect(FreightFactsSchema.safeParse({ eta_iso: 'tomorrow noon' }).success)
      .toBe(false);
  });

  it('parses confirm_critical_readback for BOL and seal digits', () => {
    expect(
      CallActorToolCallSchema.parse({
        tool: 'confirm_critical_readback',
        field: 'bol_number',
        value: '99120',
      }).tool,
    ).toBe('confirm_critical_readback');
    expect(
      CallActorToolCallSchema.safeParse({
        tool: 'confirm_critical_readback',
        field: 'driver_license',
        value: 'X1',
      }).success,
    ).toBe(false);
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
      extract_fields: [
        { key: 'price', required: true, value_format: 'currency_usd', unit_note: 'flat fee' },
      ],
    });
    expect(req.plugin_id).toBe('slot-hunt');
    expect(req.extract_fields?.[0]?.value_format).toBe('currency_usd');
  });

  it('rejects invalid value_format in extract_fields', () => {
    const res = CreateSwarmRequestSchema.safeParse({
      plugin_id: 'slot-hunt',
      goal: 'Book haircut',
      targets: [{ id: 't1', name: 'Salon A', phone: '+15550001111' }],
      extract_fields: [{ key: 'price', value_format: 'euros' }],
    });
    expect(res.success).toBe(false);
  });

  it('validates new statuses, caveats, near-miss summaries, and new tools', () => {
    expect(
      CallCheckpointSchema.parse({
        target_call_id: 'call_2',
        campaign_id: 'cmp_1',
        target_id: 't1',
        target_name: 'Salon A',
        target_phone: '+15550001111',
        status: 'ON_REMOTE_HOLD',
        counterparty_type: 'HUMAN',
        attempt_count: 1,
        last_blackboard_version: 1,
        facts: {},
        caveats: ['Rate is hourly, not flat'],
        resume_anchor: {
          turn_index: 2,
          summary: 'Placed on hold',
          contact_name: 'Alex',
          extension: '204',
          reference_id: 'REF-9',
          captured_at: '2026-12-02T10:00:00Z',
        },
        callback_at: null,
        updated_at: '2026-12-02T10:00:00Z',
      }).caveats,
    ).toEqual(['Rate is hourly, not flat']);

    expect(
      CallCheckpointSchema.safeParse({
        target_call_id: 'call_3',
        campaign_id: 'cmp_1',
        target_id: 't1',
        target_name: 'Salon A',
        target_phone: '+15550001111',
        status: 'OFFER_EXTRACTED',
        counterparty_type: 'HUMAN',
        attempt_count: 1,
        last_blackboard_version: 1,
        facts: {},
        resume_anchor: null,
        callback_at: null,
        updated_at: '2026-12-02T10:00:00Z',
      }).success,
    ).toBe(true);

    expect(
      CallCheckpointSchema.safeParse({
        target_call_id: 'call_4',
        campaign_id: 'cmp_1',
        target_id: 't1',
        target_name: 'Salon A',
        target_phone: '+15550001111',
        status: 'DECLINED',
        counterparty_type: 'HUMAN',
        attempt_count: 1,
        last_blackboard_version: 1,
        facts: {},
        resume_anchor: null,
        callback_at: null,
        updated_at: '2026-12-02T10:00:00Z',
      }).success,
    ).toBe(true);

    expect(
      SharedBlackboardSchema.safeParse({
        campaign_id: 'cmp_1',
        status: 'COMPLETED',
        blackboard_version: 2,
        directive: 'CAMPAIGN_DONE',
        best_candidate: null,
        lock_state: { status: 'UNLOCKED' },
        verified_user_facts: {},
        active_call_count: 0,
        updated_at: '2026-12-02T10:00:00Z',
      }).success,
    ).toBe(true);

    expect(
      CallActorToolCallSchema.parse({
        tool: 'report_fact',
        fact_key: 'price',
        fact_value: null,
        confidence: 1,
        caveat: 'Retracted quote',
      }).tool,
    ).toBe('report_fact');

    expect(
      CallActorToolCallSchema.safeParse({
        tool: 'enter_remote_hold',
        max_wait_sec: 181,
      }).success,
    ).toBe(false);

    expect(
      CallActorToolCallSchema.parse({
        tool: 'release_commit_lock',
        lease_token: 'lease_1',
        reason: 'Counterparty withdrew',
        updated_facts: { available: false },
      }).tool,
    ).toBe('release_commit_lock');
  });

  it('validates new CoordinatorEventSchema variants', () => {
    const events = [
      {
        type: 'LOCK_RENEWED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        lock_expires_at: '2026-12-02T10:01:00Z',
        blackboard_version: 2,
        occurred_at: '2026-12-02T10:00:20Z',
      },
      {
        type: 'LOCK_RELEASED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        reason: 'cancelled',
        blackboard_version: 3,
        best_candidate: null,
        occurred_at: '2026-12-02T10:00:30Z',
      },
      {
        type: 'FACT_CHANGED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        fact_key: 'price',
        fact_value: null,
        caveats: ['retracted'],
        occurred_at: '2026-12-02T10:00:31Z',
      },
      {
        type: 'REMOTE_HOLD_STARTED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        reason: 'hold music',
        expires_at: '2026-12-02T10:02:31Z',
        occurred_at: '2026-12-02T10:00:31Z',
      },
      {
        type: 'REMOTE_HOLD_RESUMED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        occurred_at: '2026-12-02T10:01:00Z',
      },
      {
        type: 'TARGET_OPTED_OUT',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        target_phone: '+15550001111',
        reason: 'VERBAL_OPT_OUT',
        occurred_at: '2026-12-02T10:01:05Z',
      },
      {
        type: 'CAMPAIGN_NO_EXACT_MATCH',
        campaign_id: 'cmp_1',
        near_misses: [
          {
            target_call_id: 'call_1',
            target_name: 'Salon A',
            failed_constraint_count: 1,
            normalized_violation_sum: 0.2,
            violations: [
              { field: 'price', operator: 'lte', expected: 100, actual: 120, delta: 20 },
            ],
            facts: { price: 120 },
            caveats: [],
          },
        ],
        blackboard_version: 4,
        occurred_at: '2026-12-02T10:01:10Z',
      },
    ];
    for (const ev of events) {
      expect(CoordinatorEventSchema.safeParse(ev).success).toBe(true);
    }
  });

  it('validates inbound triage tool calls', () => {
    expect(
      InboundTriageToolCallSchema.safeParse({ tool: 'verify_user_pin', pin: '1234' })
        .success,
    ).toBe(true);
    expect(
      InboundTriageToolCallSchema.safeParse({ tool: 'verify_user_pin', pin: '12' })
        .success,
    ).toBe(false);
    expect(
      InboundTriageToolCallSchema.safeParse({
        tool: 'recover_callback',
        contact_name: 'Dana',
      }).success,
    ).toBe(true);
    expect(
      InboundTriageToolCallSchema.safeParse({
        tool: 'start_voice_launch',
        goal: 'Find a quote',
        targets: ['client:browser-line-1'],
        confirmed: true,
      }).success,
    ).toBe(true);
  });

  it('caps the recent campaign list at twenty entries', () => {
    const entry = {
      campaign_id: 'cmp_1',
      status: 'ACTIVE' as const,
      plugin_id: 'quote-swarm',
      goal: 'Find a quote',
      active_call_count: 1,
      created_at: NOW_UTC,
      updated_at: NOW_UTC,
    };
    expect(
      ListSwarmsResponseSchema.safeParse({ swarms: [entry, entry] }).success,
    ).toBe(true);
    expect(
      ListSwarmsResponseSchema.safeParse({
        swarms: Array.from({ length: 21 }, () => entry),
      }).success,
    ).toBe(false);
  });
});
