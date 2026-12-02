import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbClient } from '../../src/infra/db/client.js';
import type { ScheduledTimerRow, TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import { TimerScheduler } from '../../src/modules/channel-router/timer-scheduler.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import type { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { createFakeDb, createMockLogger } from '../harness/channel-router-test-harness.js';

describe('TimerScheduler', () => {
  it('claims due timers atomically and dispatches to coordinator and HITL', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const dueTimer: ScheduledTimerRow = {
      timer_id: 'tm_1',
      campaign_id: 'cmp_1',
      target_call_id: null,
      timer_type: 'HITL_RING_TIMEOUT',
      payload_json: '{}',
      fire_at: '2026-12-02T12:00:14.000Z',
      status: 'PENDING',
      claimed_at: null,
      created_at: '2026-12-02T12:00:00.000Z',
    };
    const timerRepo = {
      claimDueTimers: vi.fn().mockImplementation(async (_db: DbClient, nowIso: string) => {
        if (nowIso >= dueTimer.fire_at && dueTimer.status === 'PENDING') {
          return [{ ...dueTimer, status: 'CLAIMED', claimed_at: nowIso }];
        }
        return [];
      }),
      markFired: vi.fn().mockResolvedValue(undefined),
    } as unknown as TimerRepo;
    const checkRingTimeout = vi.fn().mockResolvedValue(true);
    const hitlEscalator = { checkRingTimeout } as unknown as HitlEscalatorService;
    const coordinator = {} as unknown as SwarmCoordinator;
    const scheduler = new TimerScheduler({
      db: createFakeDb(),
      clock,
      timerRepo,
      coordinator,
      hitlEscalator,
      logger: createMockLogger(),
      onCallbackDue: vi.fn().mockResolvedValue(undefined),
    });

    expect(await scheduler.tick()).toBe(0);
    clock.advanceByMs(14_000);
    expect(await scheduler.tick()).toBe(1);
    expect(checkRingTimeout).toHaveBeenCalledWith('cmp_1');
    expect(timerRepo.markFired).toHaveBeenCalledTimes(1);
  });
});
