import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function addDispatcher(
  db: SqliteClient,
  repo: DispatcherRepo,
  id: string,
): Promise<void> {
  await db.execute(
    `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
     VALUES ($1, $2, 'sip', $3, $4)`,
    [`ue_${id}`, id, `sip:${id}@desk.example.com`, NOW],
  );
  await repo.upsert(db, {
    id,
    userKey: id,
    displayName: id,
    laneSet: [],
    deskEndpointId: `ue_${id}`,
    cellEndpointId: null,
    nowIso: NOW,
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
  service: DeskQueueService;
  dispatcherRepo: DispatcherRepo;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const dispatcherRepo = new DispatcherRepo();
  await addDispatcher(db, dispatcherRepo, "dsp_1");
  await addDispatcher(db, dispatcherRepo, "dsp_2");
  const service = new DeskQueueService({
    db,
    clock: new FakeClock(NOW),
    queueRepo: new EscalationQueueRepo(),
    dispatcherRepo,
    driverRepo: new DriverRepo(),
    logger: createMockLogger(),
  });
  await service.admit({
    id: "item_1",
    callId: "call_1",
    loadId: null,
    driverId: null,
    reason: "breakdown",
    summary: null,
  });
  await service.admit({
    id: "item_2",
    callId: "call_2",
    loadId: null,
    driverId: null,
    reason: "broker_dispute",
    summary: null,
  });
  return { db, service, dispatcherRepo };
}

async function count(db: SqliteClient, sql: string): Promise<number> {
  const rows = await db.query<{ count: number }>(sql);
  return rows[0]?.count ?? -1;
}

describe("desk single-call invariants", () => {
  it("never gives one dispatcher two active calls", async () => {
    const { db, service } = await setup();
    try {
      const results = await Promise.allSettled([
        service.takeItem("item_1", "dsp_1"),
        service.takeItem("item_2", "dsp_1"),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(
        await count(
          db,
          `SELECT COUNT(*) AS count FROM dispatchers WHERE active_call_id IS NOT NULL`,
        ),
      ).toBe(1);
      expect(
        await count(
          db,
          `SELECT COUNT(*) AS count FROM escalation_queue WHERE state = 'CLAIMED'`,
        ),
      ).toBe(1);
    } finally {
      await db.close();
    }
  });

  it("never creates two live attempts for one item", async () => {
    const { db, service } = await setup();
    try {
      const results = await Promise.allSettled([
        service.takeItem("item_1", "dsp_1"),
        service.takeItem("item_1", "dsp_2"),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(
        await count(
          db,
          `SELECT COUNT(*) AS count FROM escalation_queue
           WHERE id = 'item_1' AND state = 'CLAIMED'`,
        ),
      ).toBe(1);
      expect(
        await count(
          db,
          `SELECT COUNT(*) AS count FROM dispatchers WHERE active_call_id IS NOT NULL`,
        ),
      ).toBe(1);
    } finally {
      await db.close();
    }
  });
});
