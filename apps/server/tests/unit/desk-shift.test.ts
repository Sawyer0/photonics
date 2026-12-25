import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { DeskShiftService } from "../../src/modules/dispatcher-desk/desk-shift.service.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function addDispatcher(db: SqliteClient, repo: DispatcherRepo, id: string): Promise<void> {
  await repo.upsert(db, { id, userKey: id, displayName: id, laneSet: [], nowIso: NOW });
  await repo.setShiftState(db, {
    dispatcherId: id,
    state: "ON_SHIFT",
    nowIso: NOW,
    windowEndIso: "2026-12-12T20:00:00.000Z",
    newShiftId: `shift_${id}`,
  });
}

async function setup() {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const dispatcherRepo = new DispatcherRepo();
  const queueRepo = new EscalationQueueRepo();
  const logger = createMockLogger();
  await addDispatcher(db, dispatcherRepo, "dsp_1");
  const queue = new DeskQueueService({ db, clock, queueRepo, dispatcherRepo, driverRepo: new DriverRepo(), logger });
  const shift = new DeskShiftService({ db, clock, dispatcherRepo, queueRepo, logger });
  return { db, shift, queue, dispatcherRepo, queueRepo };
}

describe("DeskShiftService", () => {
  it("releases a claimed item and clears active call when dispatcher leaves shift", async () => {
    const { db, shift, queue } = await setup();
    try {
      await queue.admit({ id: "item_1", callId: "call_1", loadId: null, driverId: null, reason: "breakdown", summary: null });
      await queue.takeItem("item_1", "dsp_1");

      await shift.setShiftState("dsp_1", "OFF_SHIFT");

      const rows = await db.query<{ active_call_id: string | null }>(
        "SELECT active_call_id FROM dispatchers WHERE id = 'dsp_1'",
      );
      expect(rows[0]?.active_call_id).toBeNull();
      const item = (await queue.listQueue()).items[0];
      expect(item?.state).toBe("QUEUED");
      expect(item?.claimed_by).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("clears an active call even with no claimed queue item", async () => {
    const { db, shift, dispatcherRepo } = await setup();
    try {
      await dispatcherRepo.claimActiveCall(db, { dispatcherId: "dsp_1", callId: "call_orphan", nowIso: NOW });
      await shift.setShiftState("dsp_1", "BREAK");
      const rows = await db.query<{ active_call_id: string | null }>(
        "SELECT active_call_id FROM dispatchers WHERE id = 'dsp_1'",
      );
      expect(rows[0]?.active_call_id).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("is a no-op when state is unchanged", async () => {
    const { db, shift } = await setup();
    try {
      const readEnd = async (): Promise<string | undefined> => {
        const rows = await db.query<{ ends_at: string }>(
          "SELECT ends_at FROM dispatcher_shifts WHERE dispatcher_id = 'dsp_1' ORDER BY starts_at DESC, id DESC LIMIT 1",
        );
        return rows[0]?.ends_at;
      };
      const before = await readEnd();
      await shift.setShiftState("dsp_1", "ON_SHIFT");
      expect(await readEnd()).toBe(before);
    } finally {
      await db.close();
    }
  });
});
