import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { createLogger } from '../../src/infra/logger.js';
const logger = createLogger('silent');
import { EscalationQueueRepo } from '../../src/infra/db/repositories/escalation-queue.repo.js';
import { DispatcherRepo } from '../../src/infra/db/repositories/dispatcher.repo.js';
import { DriverRepo } from '../../src/infra/db/repositories/driver.repo.js';
import { DeskQueueService } from '../../src/modules/dispatcher-desk/desk-queue.service.js';

const NOW = '2026-05-07T12:00:00.000Z';

async function setup() {
  const db = new SqliteClient(':memory:');
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const queueRepo = new EscalationQueueRepo();
  const dispatcherRepo = new DispatcherRepo();
  const driverRepo = new DriverRepo();
  const svc = new DeskQueueService({ db, clock, queueRepo, dispatcherRepo, driverRepo, logger });
  return { db, svc, dispatcherRepo };
}

async function seedDispatcher(db: SqliteClient, dispatcherRepo: DispatcherRepo, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await dispatcherRepo.upsert(tx, { id, userKey: `user_${id}`, displayName: id, laneSet: [], nowIso: NOW });
    await dispatcherRepo.setShiftState(tx, {
      dispatcherId: id,
      state: 'ON_SHIFT',
      nowIso: NOW,
      windowEndIso: '2026-05-07T20:00:00.000Z',
      newShiftId: `shift_${id}`,
    });
  });
}

describe('DeskQueueService', () => {
  it('admits and lists queue items', async () => {
    const { db, svc } = await setup();
    try {
      await svc.admit({ id: 'q1', callId: 'call_1', campaignId: 'cmp_1', loadId: 'L1', driverId: null, reason: 'breakdown', summary: 'Truck broke down' });
      const snapshot = await svc.listQueue();
      expect(snapshot.items).toHaveLength(1);
      expect(snapshot.items[0]?.id).toBe('q1');
      expect(snapshot.items[0]?.severity).toBe('RED');
    } finally {
      await db.close();
    }
  });

  it('claims item for dispatcher and releases on close', async () => {
    const { db, svc, dispatcherRepo } = await setup();
    try {
      await seedDispatcher(db, dispatcherRepo, 'dsp_1');
      await svc.admit({ id: 'q1', callId: 'call_1', campaignId: 'cmp_1', loadId: 'L1', driverId: null, reason: 'breakdown', summary: 'Truck broke down' });
      const claimed = await svc.takeItem('q1', 'dsp_1');
      expect(claimed.item.state).toBe('CLAIMED');
      expect(claimed.item.claimed_by).toBe('dsp_1');
      const closed = await svc.closeItem('q1');
      expect(closed).toBe(true);
    } finally {
      await db.close();
    }
  });
});
