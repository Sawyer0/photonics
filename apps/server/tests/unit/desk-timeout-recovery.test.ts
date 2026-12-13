import { describe, expect, it, vi } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { DeskTimeoutRecovery } from "../../src/modules/dispatcher-desk/desk-timeout-recovery.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function addDispatcher(
  db: SqliteClient,
  repo: DispatcherRepo,
  id: string,
  createdAt: string,
): Promise<void> {
  await db.execute(
    `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
     VALUES ($1, $2, 'sip', $3, $4)`,
    [`ue_${id}`, id, `sip:${id}@desk.example.com`, createdAt],
  );
  await repo.upsert(db, {
    id,
    userKey: id,
    displayName: id,
    laneSet: ["West"],
    deskEndpointId: `ue_${id}`,
    cellEndpointId: null,
    nowIso: createdAt,
  });
  await repo.setShiftState(db, {
    dispatcherId: id,
    state: "ON_SHIFT",
    nowIso: NOW,
    windowEndIso: "2026-12-12T20:00:00.000Z",
    newShiftId: `shift_${id}`,
  });
}

async function setup(): Promise<{
  db: SqliteClient;
  recovery: DeskTimeoutRecovery;
  queueService: DeskQueueService;
  dial: ReturnType<typeof vi.fn>;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const dispatcherRepo = new DispatcherRepo();
  await addDispatcher(db, dispatcherRepo, "dsp_1", "2026-12-12T08:00:00.000Z");
  await addDispatcher(db, dispatcherRepo, "dsp_2", "2026-12-12T09:00:00.000Z");
  const driverRepo = new DriverRepo();
  await driverRepo.insert(db, {
    id: "drv_1",
    phoneE164: "+15550002001",
    displayName: "Marcus Hill",
    carrier: null,
    loadId: "LD-4412",
    lane: "West",
    nowIso: NOW,
  });
  const queueRepo = new EscalationQueueRepo();
  const queueService = new DeskQueueService({
    db,
    clock,
    queueRepo,
    dispatcherRepo,
    driverRepo,
    logger: createMockLogger(),
  });
  await queueService.admit({
    id: "item_1",
    callId: "call_1",
    loadId: "LD-4412",
    driverId: "drv_1",
    reason: "breakdown",
    summary: null,
  });
  await queueService.takeItem("item_1", "dsp_1");
  const dial = vi.fn(async () => undefined);
  const recovery = new DeskTimeoutRecovery({
    db,
    clock,
    queueRepo,
    dispatcherRepo,
    driverRepo,
    userEndpointRepo: new UserEndpointRepo(),
    logger: createMockLogger(),
    dialer: { dial },
  });
  return { db, recovery, queueService, dial };
}

describe("DeskTimeoutRecovery", () => {
  it("requeues with a timeout mark and rings the next dispatcher", async () => {
    const { db, recovery, queueService, dial } = await setup();
    try {
      const arrived = (await queueService.listQueue()).items[0]?.arrived_at;
      const result = await recovery.handleTimeout("item_1");
      expect(result.requeued).toBe(true);
      expect(result.nextDispatcherId).toBe("dsp_2");
      expect(dial).toHaveBeenCalledTimes(1);
      expect(dial).toHaveBeenCalledWith(
        expect.objectContaining({ itemId: "item_1", dispatcherId: "dsp_2" }),
      );

      const item = (await queueService.listQueue()).items[0];
      expect(item?.state).toBe("QUEUED");
      expect(item?.timeout_count).toBe(1);
      expect(item?.arrived_at).toBe(arrived);

      const rows = await db.query<{ active_call_id: string | null }>(
        `SELECT active_call_id FROM dispatchers ORDER BY id`,
      );
      expect(rows.map((row) => row.active_call_id)).toEqual([null, null]);
    } finally {
      await db.close();
    }
  });

  it("does not dial when no other dispatcher is on shift", async () => {
    const { db, recovery, dial } = await setup();
    try {
      await db.execute(`UPDATE dispatcher_shifts SET state = 'OFF_SHIFT'
                        WHERE dispatcher_id = 'dsp_2'`);
      const result = await recovery.handleTimeout("item_1");
      expect(result.requeued).toBe(true);
      expect(result.nextDispatcherId).toBeNull();
      expect(dial).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });

  it("marks a queued item that never reached a dispatcher", async () => {
    const { db, recovery, queueService } = await setup();
    try {
      await queueService.releaseTake("item_1");
      const result = await recovery.handleTimeout("item_1");
      expect(result.requeued).toBe(true);
      const item = (await queueService.listQueue()).items[0];
      expect(item?.state).toBe("QUEUED");
      expect(item?.timeout_count).toBe(1);
    } finally {
      await db.close();
    }
  });
});
