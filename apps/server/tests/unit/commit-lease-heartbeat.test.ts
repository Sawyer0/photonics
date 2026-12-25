import { describe, expect, it } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import { createLogger } from '../../src/infra/logger.js';
import {
  CommitLeaseHeartbeat,
  COMMIT_LEASE_HEARTBEAT_MS,
} from '../../src/modules/call-actor/commit-lease-heartbeat.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';

const NOW = '2026-12-11T12:00:00.000Z';

function makeBlackboard(locked: boolean): SharedBlackboard {
  return {
    campaign_id: 'camp-1',
    status: locked ? 'LOCKED' : 'ACTIVE',
    blackboard_version: 2,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: locked
      ? {
          status: 'LOCKED',
          holder_call_id: 'call-1',
          lease_token: 'lease-1',
          lock_expires_at: '2026-12-11T12:01:00.000Z',
        }
      : { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: NOW,
  };
}

function makeCoordinator(blackboard: SharedBlackboard): {
  coordinator: CoordinatorPort;
  renewals: string[];
} {
  const renewals: string[] = [];
  const coordinator: CoordinatorPort = {
    async reportFact() { return { blackboard }; },
    async requestCommitLock() { return { granted: false, blackboard }; },
    async confirmCommit() { return { confirmed: false, blackboard }; },
    async renewCommitLock(input) {
      renewals.push(input.leaseToken);
      return { renewed: true, blackboard };
    },
    async releaseCommitLock() { return { released: false, blackboard }; },
    async enterRemoteHold() { return { blackboard }; },
    async resumeRemoteHold() { return { blackboard }; },
    async escalateToUser() { return 'DISPATCHER_AVAILABLE'; },
    async scheduleCallback() {},
    async endCall() {},
  };
  return { coordinator, renewals };
}

describe('CommitLeaseHeartbeat', () => {
  it('renews a held lease every 20 seconds', () => {
    const clock = new FakeClock(NOW);
    const blackboard = makeBlackboard(true);
    const { coordinator, renewals } = makeCoordinator(blackboard);
    const heartbeat = new CommitLeaseHeartbeat({
      clock,
      coordinator,
      logger: createLogger('silent'),
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      getBlackboard: () => blackboard,
      setBlackboard: () => {},
    });

    heartbeat.tick();
    clock.advanceByMs(COMMIT_LEASE_HEARTBEAT_MS - 1);
    heartbeat.tick();
    expect(renewals).toHaveLength(0);

    clock.advanceByMs(1);
    heartbeat.tick();
    expect(renewals).toEqual(['lease-1']);

    clock.advanceByMs(COMMIT_LEASE_HEARTBEAT_MS);
    heartbeat.tick();
    expect(renewals).toHaveLength(2);
  });

  it('does nothing when this call does not hold the lease', () => {
    const clock = new FakeClock(NOW);
    const blackboard = makeBlackboard(false);
    const { coordinator, renewals } = makeCoordinator(blackboard);
    const heartbeat = new CommitLeaseHeartbeat({
      clock,
      coordinator,
      logger: createLogger('silent'),
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      getBlackboard: () => blackboard,
      setBlackboard: () => {},
    });

    clock.advanceByMs(COMMIT_LEASE_HEARTBEAT_MS * 2);
    heartbeat.tick();

    expect(renewals).toHaveLength(0);
  });
});
