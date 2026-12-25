import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { createLogger } from '../../src/infra/logger.js';
import { EscalationQueueRepo } from '../../src/infra/db/repositories/escalation-queue.repo.js';
import { DispatcherRepo } from '../../src/infra/db/repositories/dispatcher.repo.js';
import { DriverRepo } from '../../src/infra/db/repositories/driver.repo.js';
import { DeskMessageRepo } from '../../src/infra/db/repositories/desk-message.repo.js';
import { DeskQueueService } from '../../src/modules/dispatcher-desk/desk-queue.service.js';
import { DeskThreadService } from '../../src/modules/dispatcher-desk/desk-thread.service.js';
import { DeskShiftService } from '../../src/modules/dispatcher-desk/desk-shift.service.js';

describe('desk walkthrough (join/round desk-only)', () => {
  it('queues an escalation, claims it, and records notes', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    const clock = new FakeClock('2026-05-07T12:00:00.000Z');
    const logger = createLogger('silent');
    const queueRepo = new EscalationQueueRepo();
    const dispatcherRepo = new DispatcherRepo();
    const driverRepo = new DriverRepo();
    const queue = new DeskQueueService({ db, clock, queueRepo, dispatcherRepo, driverRepo, logger });
    const thread = new DeskThreadService({ db, clock, queueRepo, messageRepo: new DeskMessageRepo(), logger });
    const shift = new DeskShiftService({ db, clock, dispatcherRepo, queueRepo, logger });

    await db.transaction(async (tx) => {
      await dispatcherRepo.upsert(tx, { id: 'dsp_1', userKey: 'u1', displayName: 'Dana', laneSet: [], nowIso: clock.now().toISOString() });
    });
    await shift.setShiftState('dsp_1', 'ON_SHIFT');

    await queue.admit({ id: 'q1', callId: 'call_1', campaignId: 'cmp_1', loadId: 'L1', driverId: null, reason: 'breakdown', summary: 'Truck broke down' });
    const claimed = await queue.takeItem('q1', 'dsp_1');
    expect(claimed.item.state).toBe('CLAIMED');

    await thread.postAgentNote('q1', 'Driver reported breakdown.');
    await thread.postDispatcherNote('q1', 'I will handle it.');
    const messages = await thread.listThread('q1');
    expect(messages).toHaveLength(2);

    await db.close();
  });
});
