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
});
