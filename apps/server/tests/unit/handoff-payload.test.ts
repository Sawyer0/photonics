import { describe, expect, it } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import {
  buildHandoffPayload,
  handoffIdFor,
} from '../../src/modules/hitl-escalator/handoff-payload.js';

function blackboard(overrides: Partial<SharedBlackboard> = {}): SharedBlackboard {
  return {
    campaign_id: 'camp_1',
    status: 'ACTIVE',
    blackboard_version: 4,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: '2026-12-02T12:00:00.000Z',
    ...overrides,
  };
}

describe('buildHandoffPayload', () => {
  it('produces the documented attributes from a blackboard snapshot', () => {
    const payload = buildHandoffPayload({
      campaignId: 'camp_1',
      targetCallId: 'call_1',
      escalationReason: 'Driver reported breakdown',
      loadId: '1042',
      blackboard: blackboard({
        best_candidate: {
          target_call_id: 'call_1',
          target_name: 'Driver Mike',
          score: 1,
          facts: { load_status: 'AMBER', milestone: 'IN_TRANSIT' },
          caveats: [],
          updated_at: '2026-12-02T12:00:00.000Z',
        },
        verified_user_facts: { load_status: 'RED' },
      }),
      mode: 'studio',
    });

    expect(payload).toEqual({
      handoffId: handoffIdFor('camp_1', 'call_1', 'Driver reported breakdown'),
      campaignId: 'camp_1',
      targetCallId: 'call_1',
      loadId: '1042',
      loadStatus: 'RED',
      milestone: 'IN_TRANSIT',
      escalationReason: 'Driver reported breakdown',
      summary: 'Load 1042 is RED: Driver reported breakdown',
      mode: 'studio',
      dispatcherEndpointKind: 'unknown',
      dispatcherSipDomain: null,
    });
  });

  it('carries the dispatcher endpoint kind and the configured SIP domain', () => {
    const payload = buildHandoffPayload({
      campaignId: 'camp_sip',
      targetCallId: 'call_sip',
      escalationReason: 'Driver reported breakdown',
      blackboard: blackboard({ campaign_id: 'camp_sip' }),
      mode: 'studio',
      dispatcherEndpointKind: 'sip',
      dispatcherSipDomain: 'sip:pbx.example.com',
    });

    expect(payload.dispatcherEndpointKind).toBe('sip');
    expect(payload.dispatcherSipDomain).toBe('sip:pbx.example.com');
  });

  it('drops the SIP domain when the dispatcher endpoint is a phone', () => {
    const payload = buildHandoffPayload({
      campaignId: 'camp_phone',
      targetCallId: 'call_phone',
      escalationReason: 'Dispatcher requested',
      blackboard: blackboard({ campaign_id: 'camp_phone' }),
      mode: 'studio',
      dispatcherEndpointKind: 'phone',
      dispatcherSipDomain: 'sip:pbx.example.com',
    });

    expect(payload.dispatcherEndpointKind).toBe('phone');
    expect(payload.dispatcherSipDomain).toBeNull();
  });

  it('falls back to UNKNOWN when the blackboard has no status facts', () => {
    const payload = buildHandoffPayload({
      campaignId: 'camp_2',
      targetCallId: 'call_2',
      escalationReason: 'Dispatcher requested',
      blackboard: blackboard({ campaign_id: 'camp_2' }),
      mode: 'tac',
    });

    expect(payload.loadId).toBeNull();
    expect(payload.loadStatus).toBe('UNKNOWN');
    expect(payload.milestone).toBe('UNKNOWN');
    expect(payload.summary).toBe('Load unknown is UNKNOWN: Dispatcher requested');
    expect(payload.mode).toBe('tac');
  });

  it('keeps the handoff id stable for the same campaign, call, and reason', () => {
    const first = handoffIdFor('camp_1', 'call_1', 'breakdown');
    const second = handoffIdFor('camp_1', 'call_1', 'breakdown');
    const other = handoffIdFor('camp_1', 'call_1', 'detention');
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it('truncates an over-long summary to the documented limit', () => {
    const payload = buildHandoffPayload({
      campaignId: 'camp_3',
      targetCallId: 'call_3',
      escalationReason: 'x'.repeat(400),
      blackboard: blackboard({ campaign_id: 'camp_3' }),
      mode: 'studio',
    });
    expect(payload.summary.length).toBe(200);
    expect(payload.summary.endsWith('…')).toBe(true);
  });
});
