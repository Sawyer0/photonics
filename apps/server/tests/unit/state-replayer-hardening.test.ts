import { describe, expect, it } from 'vitest';
import type { CampaignEventRow } from '../../src/infra/db/repositories/event-log.repo.js';
import { StateReplayer } from '../../src/modules/coordinator/state-replayer.js';

function makeRow(seq: number, payload: Record<string, unknown>): CampaignEventRow {
  return {
    seq,
    campaign_id: 'cmp_1',
    event_type: String(payload['type'] ?? ''),
    payload_json: JSON.stringify(payload),
    occurred_at: String(payload['occurred_at'] ?? '2026-12-02T10:00:00Z'),
  };
}

describe('StateReplayer hardening events', () => {
  const replayer = new StateReplayer();

  const baseCreated = {
    type: 'CAMPAIGN_CREATED',
    campaign_id: 'cmp_1',
    spec: {
      campaign_id: 'cmp_1',
      plugin_id: 'slot-hunt',
      goal: 'Book haircut',
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
      targets: [{ id: 't1', name: 'Salon A', phone: '+15550001111' }],
      max_concurrency: 5,
      fan_in_mode: 'FIRST_MATCH',
      commit_authority: 'AUTO_COMMIT',
    },
    expires_at: '2026-12-02T11:00:00Z',
    occurred_at: '2026-12-02T10:00:00Z',
  };

  it('replays legacy event fixtures cleanly', () => {
    const state = replayer.replay([
      makeRow(1, baseCreated),
      makeRow(2, {
        type: 'FACT_REPORTED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        fact_key: 'price',
        fact_value: 100,
        confidence: 0.9,
        occurred_at: '2026-12-02T10:01:00Z',
      }),
      makeRow(3, {
        type: 'LOCK_GRANTED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        lock_expires_at: '2026-12-02T10:01:45Z',
        blackboard_version: 2,
        occurred_at: '2026-12-02T10:01:00Z',
      }),
    ]);

    expect(state.status).toBe('LOCKED');
    expect(state.calls.get('call_1')?.facts['price']).toBe(100);
    expect(state.calls.get('call_1')?.caveats).toEqual([]);
    expect(state.near_misses).toEqual([]);
  });

  it('replays lease renewal/release, fact retraction, remote hold, opt-out, and near-miss events', () => {
    const state = replayer.replay([
      makeRow(1, baseCreated),
      makeRow(2, {
        type: 'LOCK_GRANTED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        lock_expires_at: '2026-12-02T10:01:45Z',
        blackboard_version: 2,
        occurred_at: '2026-12-02T10:01:00Z',
      }),
      makeRow(3, {
        type: 'LOCK_RENEWED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        lock_expires_at: '2026-12-02T10:02:05Z',
        blackboard_version: 3,
        occurred_at: '2026-12-02T10:01:20Z',
      }),
      makeRow(4, {
        type: 'LOCK_RELEASED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        lease_token: 'lease_1',
        reason: 'counterparty withdrew',
        blackboard_version: 4,
        best_candidate: null,
        occurred_at: '2026-12-02T10:01:30Z',
      }),
      makeRow(5, {
        type: 'FACT_CHANGED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        fact_key: 'price',
        fact_value: 120,
        caveats: ['hourly rate'],
        occurred_at: '2026-12-02T10:01:35Z',
      }),
      makeRow(6, {
        type: 'FACT_CHANGED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        fact_key: 'price',
        fact_value: null,
        caveats: [],
        occurred_at: '2026-12-02T10:01:36Z',
      }),
      makeRow(7, {
        type: 'REMOTE_HOLD_STARTED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        reason: 'music',
        expires_at: '2026-12-02T10:03:36Z',
        occurred_at: '2026-12-02T10:01:36Z',
      }),
      makeRow(8, {
        type: 'REMOTE_HOLD_RESUMED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        occurred_at: '2026-12-02T10:02:00Z',
      }),
      makeRow(9, {
        type: 'TARGET_OPTED_OUT',
        campaign_id: 'cmp_1',
        target_call_id: 'call_2',
        target_phone: '+15550002222',
        reason: 'VERBAL_OPT_OUT',
        occurred_at: '2026-12-02T10:02:10Z',
      }),
      makeRow(10, {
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
        blackboard_version: 5,
        occurred_at: '2026-12-02T10:02:15Z',
      }),
    ]);

    expect(state.status).toBe('ACTIVE');
    expect(state.lock_state.status).toBe('UNLOCKED');
    expect(state.blackboard_version).toBe(5);
    expect(state.calls.get('call_1')?.status).toBe('IN_PROGRESS');
    expect(state.calls.get('call_1')?.facts['price']).toBeUndefined();
    expect(state.calls.get('call_2')?.status).toBe('DECLINED');
    expect(state.near_misses).toHaveLength(1);
    expect(state.pending_timers.some((t) => t.timer_type === 'COMMIT_LEASE_EXPIRE')).toBe(false);
    expect(state.pending_timers.some((t) => t.timer_type === 'REMOTE_HOLD_TIMEOUT')).toBe(false);
  });
});
