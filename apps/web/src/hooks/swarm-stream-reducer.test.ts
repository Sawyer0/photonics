import { describe, expect, it } from 'vitest';
import type { CoordinatorEvent } from '@swarm-voice/contracts';
import {
  applyCoordinatorEvent,
  type SwarmStreamProjection,
} from './swarm-stream-reducer';

const emptyProjection: SwarmStreamProjection = {
  blackboard: null,
  calls: [],
  pendingHitl: [],
  transcriptsByCall: {},
};

describe('applyCoordinatorEvent', () => {
  it('deduplicates pending HITL prompts by fact-key hash', () => {
    const event: CoordinatorEvent = {
      type: 'HITL_ESCALATED',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      missing_fact_keys: ['vehicle_vin'],
      fact_key_hash: 'vin-hash',
      occurred_at: '2026-12-02T12:00:00.000Z',
    };

    const first = applyCoordinatorEvent(emptyProjection, event);
    const second = applyCoordinatorEvent(first, event);

    expect(first.pendingHitl).toEqual([
      {
        factKeyHash: 'vin-hash',
        targetCallId: 'call-1',
        missingFactKeys: ['vehicle_vin'],
        occurredAt: '2026-12-02T12:00:00.000Z',
      },
    ]);
    expect(second).toBe(first);
  });

  it('keeps only the latest 20 transcript deltas for a call', () => {
    const existing = Array.from({ length: 20 }, (_, index) => ({
      speaker: 'AI' as const,
      text: `line-${index}`,
      isFinal: true,
      occurredAt: '2026-12-02T12:00:00.000Z',
    }));
    const previous: SwarmStreamProjection = {
      ...emptyProjection,
      transcriptsByCall: { 'call-1': existing },
    };
    const event: CoordinatorEvent = {
      type: 'TRANSCRIPT_DELTA',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      speaker: 'COUNTERPARTY',
      text: 'latest',
      is_final: false,
      occurred_at: '2026-12-02T12:00:01.000Z',
    };

    const next = applyCoordinatorEvent(previous, event);
    const lines = next.transcriptsByCall['call-1'];

    expect(lines).toHaveLength(20);
    expect(lines?.[0]?.text).toBe('line-1');
    expect(lines?.[19]?.text).toBe('latest');
  });

  it('handles CAMPAIGN_CREATED, HITL_RING_STARTED, CALLBACK_SCHEDULED, and FAN_IN_BARRIER_SET as no-ops', () => {
    const noOps: CoordinatorEvent[] = [
      {
        type: 'CAMPAIGN_CREATED',
        campaign_id: 'campaign-1',
        spec: {
          campaign_id: 'campaign-1',
          plugin_id: 'quote-swarm',
          goal: 'Get a quote',
          targets: [{ id: 't1', name: 'Shop 1', phone: '+15550001111', metadata: {} }],
          hard_constraints: [],
          ranking_rules: [],
          hitl_policy: {
            ring_timeout_ms: 14_000,
            coalesce_window_ms: 5_000,
            sms_fallback: true,
          },
          max_concurrency: 3,
          fan_in_mode: 'FIRST_MATCH',
          commit_authority: 'AUTO_COMMIT',
        },
        expires_at: '2026-12-02T12:10:00.000Z',
        occurred_at: '2026-12-02T12:00:00.000Z',
      },
      {
        type: 'HITL_RING_STARTED',
        campaign_id: 'campaign-1',
        escalation_id: 'esc-1',
        expires_at: '2026-12-02T12:00:15.000Z',
        occurred_at: '2026-12-02T12:00:01.000Z',
      },
      {
        type: 'CALLBACK_SCHEDULED',
        campaign_id: 'campaign-1',
        target_call_id: 'call-1',
        fire_at: '2026-12-02T12:05:00.000Z',
        reason: 'On hold',
        occurred_at: '2026-12-02T12:00:02.000Z',
      },
      {
        type: 'FAN_IN_BARRIER_SET',
        campaign_id: 'campaign-1',
        expires_at: '2026-12-02T12:10:00.000Z',
        pending_call_ids: ['call-1'],
        occurred_at: '2026-12-02T12:00:03.000Z',
      },
    ];

    for (const event of noOps) {
      expect(applyCoordinatorEvent(emptyProjection, event)).toBe(emptyProjection);
    }
  });

  it('updates blackboard on BLACKBOARD_UPDATED, LOCK_GRANTED, LOCK_EXPIRED, and CAMPAIGN_COMPLETED', () => {
    const baseProjection: SwarmStreamProjection = {
      ...emptyProjection,
      blackboard: {
        campaign_id: 'campaign-1',
        blackboard_version: 1,
        status: 'ACTIVE',
        directive: 'CONTINUE',
        best_candidate: null,
        verified_user_facts: { vehicle_vin: '1234' },
        active_call_count: 1,
        lock_state: { status: 'UNLOCKED' },
        updated_at: '2026-12-02T12:00:00.000Z',
      },
      pendingHitl: [
        {
          factKeyHash: 'vin-hash',
          targetCallId: 'call-1',
          missingFactKeys: ['vehicle_vin'],
          occurredAt: '2026-12-02T12:00:00.000Z',
        },
      ],
    };

    const updated = applyCoordinatorEvent(baseProjection, {
      type: 'BLACKBOARD_UPDATED',
      campaign_id: 'campaign-1',
      blackboard_version: 2,
      directive: 'PIVOT_NEGOTIATION',
      best_candidate: {
        target_call_id: 'call-1',
        target_name: 'Shop 1',
        score: 0.9,
        facts: {},
        caveats: [],
        updated_at: '2026-12-02T12:01:00.000Z',
      },
      occurred_at: '2026-12-02T12:01:00.000Z',
    });
    expect(updated.blackboard?.blackboard_version).toBe(2);
    expect(updated.blackboard?.directive).toBe('PIVOT_NEGOTIATION');
    expect(updated.pendingHitl).toEqual([]);

    const locked = applyCoordinatorEvent(updated, {
      type: 'LOCK_GRANTED',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      lease_token: 'lease-1',
      lock_expires_at: '2026-12-02T12:02:00.000Z',
      blackboard_version: 3,
      occurred_at: '2026-12-02T12:01:10.000Z',
    });
    expect(locked.blackboard?.status).toBe('LOCKED');
    expect(locked.blackboard?.lock_state.status).toBe('LOCKED');

    const expired = applyCoordinatorEvent(locked, {
      type: 'LOCK_EXPIRED',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      lease_token: 'lease-1',
      blackboard_version: 4,
      best_candidate: null,
      occurred_at: '2026-12-02T12:02:05.000Z',
    });
    expect(expired.blackboard?.status).toBe('ACTIVE');
    expect(expired.blackboard?.lock_state.status).toBe('UNLOCKED');
    expect(expired.blackboard?.best_candidate).toBeNull();

    const completed = applyCoordinatorEvent(
      {
        ...expired,
        pendingHitl: [
          {
            factKeyHash: 'other-hash',
            targetCallId: 'call-1',
            missingFactKeys: ['plate'],
            occurredAt: '2026-12-02T12:02:10.000Z',
          },
        ],
      },
      {
        type: 'CAMPAIGN_COMPLETED',
        campaign_id: 'campaign-1',
        status: 'BOOKED',
        reason: 'Booked',
        winning_call_id: 'call-1',
        blackboard_version: 5,
        occurred_at: '2026-12-02T12:03:00.000Z',
      },
    );
    expect(completed.blackboard?.status).toBe('BOOKED');
    expect(completed.pendingHitl).toEqual([]);
  });

  it('updates call facts on FACT_REPORTED and call status on CALL_CHECKPOINTED', () => {
    const baseProjection: SwarmStreamProjection = {
      ...emptyProjection,
      calls: [
        {
          campaign_id: 'campaign-1',
          target_call_id: 'call-1',
          target_id: 't1',
          target_name: 'Shop 1',
          target_phone: '+15550001111',
          status: 'DIALING',
          attempt_count: 1,
          last_blackboard_version: 1,
          callback_at: null,
          counterparty_type: 'UNKNOWN',
          caveats: [],
          facts: {},
          resume_anchor: null,
          updated_at: '2026-12-02T12:00:00.000Z',
        },
      ],
    };

    const withFact = applyCoordinatorEvent(baseProjection, {
      type: 'FACT_REPORTED',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      fact_key: 'price',
      fact_value: '$45',
      confidence: 0.95,
      occurred_at: '2026-12-02T12:00:10.000Z',
    });
    expect(withFact.calls[0]?.facts).toEqual({ price: '$45' });

    const checkpointed = applyCoordinatorEvent(withFact, {
      type: 'CALL_CHECKPOINTED',
      campaign_id: 'campaign-1',
      target_call_id: 'call-1',
      status: 'IN_PROGRESS',
      resume_anchor: {
        turn_index: 1,
        summary: 'Discussing quote',
        captured_at: '2026-12-02T12:00:20.000Z',
      },
      occurred_at: '2026-12-02T12:00:20.000Z',
    });
    expect(checkpointed.calls[0]?.status).toBe('IN_PROGRESS');
    expect(checkpointed.calls[0]?.resume_anchor?.summary).toBe('Discussing quote');
  });
});
