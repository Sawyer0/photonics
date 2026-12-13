import { describe, expect, it, vi } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { seedDesk } from "../../src/infra/db/seed-desk.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DeskMessageRepo } from "../../src/infra/db/repositories/desk-message.repo.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { resolveDriverIdentity } from "../../src/modules/channel-router/driver-identity.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { DeskShiftService } from "../../src/modules/dispatcher-desk/desk-shift.service.js";
import { DeskThreadService } from "../../src/modules/dispatcher-desk/desk-thread.service.js";
import { DeskTimeoutRecovery } from "../../src/modules/dispatcher-desk/desk-timeout-recovery.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

describe("desk walkthrough", () => {
  it("runs identity, queue, swap, timeout, and thread relay on seeded data", async () => {
    const db = new SqliteClient(":memory:");
    try {
      await runMigrations(db);
      const clock = new FakeClock(NOW);
      await seedDesk(db, clock);

      // 1. An inbound call from a seeded driver resolves to their load and lane.
      const identity = await resolveDriverIdentity(
        db,
        new DriverRepo(),
        "+1 (555) 000-2001",
      );
      expect(identity.kind).toBe("KNOWN");
      expect(identity.profile.displayName).toBe("Marcus Hill");
      expect(identity.profile.loadId).toBe("LD-4412");

      const logger = createMockLogger();
      const queueRepo = new EscalationQueueRepo();
      const dispatcherRepo = new DispatcherRepo();
      const driverRepo = new DriverRepo();
      const userEndpointRepo = new UserEndpointRepo();
      const queue = new DeskQueueService({
        db,
        clock,
        queueRepo,
        dispatcherRepo,
        driverRepo,
        logger,
      });

      // 2. Three escalations land in one ranked queue.
      await queue.admit({
        id: "item_amber_1", callId: "call_a1", loadId: "LD-7781", driverId: "drv_priya",
        reason: "broker_dispute", summary: "Rate dispute",
      });
      clock.advanceByMs(1000);
      await queue.admit({
        id: "item_amber_2", callId: "call_a2", loadId: "LD-1203", driverId: "drv_tom",
        reason: "paperwork", summary: "Missing BOL",
      });
      clock.advanceByMs(1000);
      await queue.admit({
        id: "item_red", callId: "call_r1", loadId: "LD-4412", driverId: "drv_marcus",
        reason: "breakdown", summary: "Truck is down",
      });
      const ranked = await queue.listQueue();
      expect(ranked.items.map((entry) => entry.id)).toEqual([
        "item_red",
        "item_amber_1",
        "item_amber_2",
      ]);

      // 3. One dispatcher takes the RED item, then swaps off shift.
      const taken = await queue.takeItem("item_red", "dsp_dana");
      expect(taken.dispatcher.active_call_id).toBe("call_r1");
      const shift = new DeskShiftService({
        db, clock, dispatcherRepo, queueRepo, userEndpointRepo, logger,
      });
      const swap = await shift.setShiftState("dsp_dana", "OFF_SHIFT");
      expect(swap.nextDispatcherId).toBe("dsp_miguel");
      expect(swap.retargetedItems).toBe(3);

      // 4. A new take times out and returns to the queue with a mark.
      await queue.takeItem("item_red", "dsp_miguel");
      const arrived = (await queue.listQueue()).items[0]?.arrived_at;
      const recovery = new DeskTimeoutRecovery({
        db, clock, queueRepo, dispatcherRepo, driverRepo, userEndpointRepo, logger,
        dialer: { dial: vi.fn(async () => undefined) },
      });
      clock.advanceByMs(14_000);
      const timeout = await recovery.handleTimeout("item_red");
      expect(timeout.requeued).toBe(true);
      const requeued = (await queue.listQueue()).items.find(
        (entry) => entry.id === "item_red",
      );
      expect(requeued?.timeout_count).toBe(1);
      expect(requeued?.arrived_at).toBe(arrived);

      // 5. A dispatcher ruling is relayed to the driver and recorded.
      const relay = vi.fn(async () => "DELIVERED" as const);
      const thread = new DeskThreadService({
        db, clock, queueRepo, messageRepo: new DeskMessageRepo(), logger,
        relay: { relay },
      });
      const ruling = await thread.postDispatcherReply(
        "item_red",
        "Approved the tow; driver may proceed.",
      );
      expect(relay).toHaveBeenCalledTimes(1);
      expect(ruling.relay_outcome).toBe("DELIVERED");
      expect(await thread.listThread("item_red")).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
