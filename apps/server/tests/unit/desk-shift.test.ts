import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { DeskShiftService } from "../../src/modules/dispatcher-desk/desk-shift.service.js";
import { resolveOnShiftDispatcher } from "../../src/modules/dispatcher-desk/on-shift-resolver.js";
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
    laneSet: [],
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
  shift: DeskShiftService;
  queue: DeskQueueService;
  dispatcherRepo: DispatcherRepo;
  queueRepo: EscalationQueueRepo;
  userEndpointRepo: UserEndpointRepo;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const dispatcherRepo = new DispatcherRepo();
  const queueRepo = new EscalationQueueRepo();
  const userEndpointRepo = new UserEndpointRepo();
  const logger = createMockLogger();
  await addDispatcher(db, dispatcherRepo, "dsp_1", "2026-12-12T08:00:00.000Z");
  await addDispatcher(db, dispatcherRepo, "dsp_2", "2026-12-12T09:00:00.000Z");
  const queue = new DeskQueueService({
    db,
    clock,
    queueRepo,
    dispatcherRepo,
    driverRepo: new DriverRepo(),
    logger,
  });
  const shift = new DeskShiftService({
    db,
    clock,
    dispatcherRepo,
    queueRepo,
    userEndpointRepo,
    logger,
  });
  return { db, shift, queue, dispatcherRepo, queueRepo, userEndpointRepo };
}

async function admitThree(queue: DeskQueueService): Promise<void> {
  for (let index = 1; index <= 3; index += 1) {
    await queue.admit({
      id: `item_${index}`,
      callId: `call_${index}`,
      loadId: null,
      driverId: null,
      reason: "breakdown",
      summary: null,
    });
  }
}

describe("DeskShiftService", () => {
  it("re-targets three queued items exactly once when a dispatcher leaves", async () => {
    const { db, shift, queue, dispatcherRepo, queueRepo, userEndpointRepo } =
      await setup();
    try {
      await admitThree(queue);
      const first = await shift.setShiftState("dsp_1", "OFF_SHIFT");
      expect(first.retargetedItems).toBe(3);
      expect(first.nextDispatcherId).toBe("dsp_2");

      const second = await shift.setShiftState("dsp_1", "OFF_SHIFT");
      expect(second.retargetedItems).toBe(0);

      const open = await queueRepo.listOpenOrdered(db);
      expect(open).toHaveLength(3);
      expect(open.every((item) => item.state === "QUEUED")).toBe(true);

      const target = await resolveOnShiftDispatcher(
        db,
        { dispatcherRepo, userEndpointRepo },
        { nowIso: NOW },
      );
      expect(target.kind === "DISPATCHER" ? target.dispatcher.id : null).toBe("dsp_2");
    } finally {
      await db.close();
    }
  });

  it("counts only items whose target actually changes", async () => {
    const { db, shift, queue, queueRepo } = await setup();
    try {
      await admitThree(queue);
      // Pre-aim every item at the next dispatcher: the swap must count zero.
      await queueRepo.retargetOpenItems(db, {
        dispatcherId: "dsp_2",
        nowIso: NOW,
      });
      const result = await shift.setShiftState("dsp_1", "OFF_SHIFT");
      expect(result.nextDispatcherId).toBe("dsp_2");
      expect(result.retargetedItems).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("releases a claimed item and the active call across the swap", async () => {
    const { db, shift, queue } = await setup();
    try {
      await queue.admit({
        id: "item_1",
        callId: "call_1",
        loadId: null,
        driverId: null,
        reason: "breakdown",
        summary: null,
      });
      await queue.takeItem("item_1", "dsp_1");
      const result = await shift.setShiftState("dsp_1", "BREAK");
      expect(result.retargetedItems).toBe(1);

      const rows = await db.query<{ active_call_id: string | null }>(
        `SELECT active_call_id FROM dispatchers WHERE id = 'dsp_1'`,
      );
      expect(rows[0]?.active_call_id).toBeNull();
      const item = (await queue.listQueue()).items[0];
      expect(item?.state).toBe("QUEUED");
    } finally {
      await db.close();
    }
  });

  it("does not extend the shift window when the state is unchanged", async () => {
    const { db, shift } = await setup();
    try {
      await shift.setShiftState("dsp_1", "OFF_SHIFT");
      const readEnd = async (): Promise<string | undefined> => {
        const rows = await db.query<{ ends_at: string }>(
          `SELECT ends_at FROM dispatcher_shifts
           WHERE dispatcher_id = 'dsp_1'
           ORDER BY starts_at DESC, id DESC LIMIT 1`,
        );
        return rows[0]?.ends_at;
      };
      const before = await readEnd();
      const second = await shift.setShiftState("dsp_1", "OFF_SHIFT");
      expect(second.retargetedItems).toBe(0);
      expect(await readEnd()).toBe(before);
    } finally {
      await db.close();
    }
  });

  it("clears an active call even with no claimed queue item", async () => {
    const { db, shift, dispatcherRepo } = await setup();
    try {
      await dispatcherRepo.claimActiveCall(db, {
        dispatcherId: "dsp_1",
        callId: "call_orphan",
        nowIso: NOW,
      });
      await shift.setShiftState("dsp_1", "OFF_SHIFT");
      const rows = await db.query<{ active_call_id: string | null }>(
        `SELECT active_call_id FROM dispatchers WHERE id = 'dsp_1'`,
      );
      expect(rows[0]?.active_call_id).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("reports zero re-targeted items when nobody else is on shift", async () => {
    const { db, shift, queue } = await setup();
    try {
      await db.execute(
        `UPDATE dispatcher_shifts SET state = 'OFF_SHIFT'
         WHERE dispatcher_id = 'dsp_2'`,
      );
      await queue.admit({
        id: "item_1",
        callId: "call_1",
        loadId: null,
        driverId: null,
        reason: "breakdown",
        summary: null,
      });
      const result = await shift.setShiftState("dsp_1", "OFF_SHIFT");
      expect(result.nextDispatcherId).toBeNull();
      expect(result.retargetedItems).toBe(0);
      expect((await queue.listQueue()).items).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
