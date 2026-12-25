import { afterEach, describe, expect, it } from 'vitest';
import { setupServer } from '../harness/http-api-test-harness.js';
import { DispatcherRepo } from '../../src/infra/db/repositories/dispatcher.repo.js';
import { EscalationQueueRepo } from '../../src/infra/db/repositories/escalation-queue.repo.js';
import { DeskQueueService } from '../../src/modules/dispatcher-desk/desk-queue.service.js';
import { DeskThreadService } from '../../src/modules/dispatcher-desk/desk-thread.service.js';
import { DeskMessageRepo } from '../../src/infra/db/repositories/desk-message.repo.js';
import { resolveOnShiftDispatcher } from '../../src/modules/dispatcher-desk/on-shift-resolver.js';


const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length > 0) { const c = closers.pop(); if (c) await c(); } });

function windowEnd(nowIso: string): string { return new Date(Date.parse(nowIso) + 12 * 60 * 60 * 1000).toISOString(); }

describe('desk escalation path', () => {
  it('queues escalation and claims for on-shift dispatcher without dialing/SMS', async () => {
    const server = await setupServer();
    closers.push(server.close);
    const nowIso = server.harness.clock.now().toISOString();
    const dispatcherRepo = new DispatcherRepo();
    await dispatcherRepo.upsert(server.harness.db, { id: 'dsp_1', userKey: 'u1', displayName: 'Dana', laneSet: [], nowIso });
    await dispatcherRepo.setShiftState(server.harness.db, { dispatcherId: 'dsp_1', state: 'ON_SHIFT', nowIso, windowEndIso: windowEnd(nowIso), newShiftId: 'shift_1' });

    // Simulate the runtime escalation path
    const queueRepo = new EscalationQueueRepo();
    const { DriverRepo } = await import('../../src/infra/db/repositories/driver.repo.js');
    const queueService = new DeskQueueService({ db: server.harness.db, clock: server.harness.clock, queueRepo, dispatcherRepo, driverRepo: new DriverRepo(), logger: server.harness.logger });
    const thread = new DeskThreadService({ db: server.harness.db, clock: server.harness.clock, queueRepo, messageRepo: new DeskMessageRepo(), logger: server.harness.logger });
    const resolution = await server.harness.db.transaction(async (tx) => resolveOnShiftDispatcher(tx, { dispatcherRepo }, { nowIso }));

    await queueService.admit({ id: 'q1', callId: 'call_1', campaignId: 'cmp_1', loadId: 'L1', driverId: null, reason: 'breakdown', summary: 'breakdown' });
    let outcome: string = 'NO_DISPATCHER_ON_SHIFT';
    if (resolution.kind === 'DISPATCHER') {
      await queueService.takeItem('q1', resolution.dispatcher.id);
      outcome = 'DISPATCHER_AVAILABLE';
    }
    await thread.postAgentNote('q1', 'Escalation: breakdown (load L1). Driver: unknown.');

    expect(outcome).toBe('DISPATCHER_AVAILABLE');
    const snapshot = await queueService.listQueue();
    expect(snapshot.items[0]?.state).toBe('CLAIMED');
    expect((server.harness.twilio as any).outboundCalls).toHaveLength(0);
    expect((server.harness.twilio as any).sentSms).toHaveLength(0);
  });
});
