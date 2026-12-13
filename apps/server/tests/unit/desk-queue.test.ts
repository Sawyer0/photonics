import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  DEFAULT_AVERAGE_HANDLE_SECONDS,
  DeskQueueService,
} from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { severityForReason } from "../../src/modules/dispatcher-desk/escalation-severity.js";
import { describeQueueState } from "../../src/modules/dispatcher-desk/queue-state.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup(): Promise<{ db: SqliteClient; clock: FakeClock; service: DeskQueueService }> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const service = new DeskQueueService({
    db,
    clock,
    queueRepo: new EscalationQueueRepo(),
    dispatcherRepo: new DispatcherRepo(),
    driverRepo: new DriverRepo(),
    logger: createMockLogger(),
  });
  return { db, clock, service };
}

function admit(id: string, reason: string) {
  return {
    id,
    callId: `call_${id}`,
    loadId: null,
    driverId: null,
    reason,
    summary: `summary ${id}`,
  };
}

describe("escalation severity", () => {
  it("ranks equipment and safety RED, commercial and paperwork AMBER", () => {
    expect(severityForReason("breakdown")).toBe("RED");
    expect(severityForReason("Accident")).toBe("RED");
    expect(severityForReason("broker_dispute")).toBe("AMBER");
    expect(severityForReason("paperwork")).toBe("AMBER");
    expect(severityForReason("something new")).toBe("AMBER");
  });

  it("names every queue state", () => {
    expect(describeQueueState("QUEUED")).toBe("waiting");
    expect(describeQueueState("CLAIMED")).toBe("with a dispatcher");
    expect(describeQueueState("CLOSED")).toBe("closed");
  });
});

describe("DeskQueueService", () => {
  it("orders by severity then arrival and exposes wait and position", async () => {
    const { db, clock, service } = await setup();
    try {
      await service.admit(admit("amber", "broker_dispute"));
      clock.advanceByMs(60_000);
      await service.admit(admit("red", "breakdown"));

      const snapshot = await service.listQueue();
      expect(snapshot.items.map((item) => item.id)).toEqual(["red", "amber"]);
      expect(snapshot.items[0]?.position).toBe(1);
      expect(snapshot.items[0]?.wait_seconds).toBe(0);
      expect(snapshot.items[1]?.wait_seconds).toBe(60);
      expect(snapshot.averageHandleSeconds).toBe(DEFAULT_AVERAGE_HANDLE_SECONDS);
    } finally {
      await db.close();
    }
  });

  it("keeps same-severity items first in, first out", async () => {
    const { db, clock, service } = await setup();
    try {
      await service.admit(admit("first", "breakdown"));
      clock.advanceByMs(60_000);
      await service.admit(admit("second", "accident"));
      const snapshot = await service.listQueue();
      expect(snapshot.items.map((item) => item.id)).toEqual(["first", "second"]);
    } finally {
      await db.close();
    }
  });

  it("lets exactly one claimer win", async () => {
    const { db, service } = await setup();
    try {
      await service.admit(admit("item", "breakdown"));
      const results = await Promise.allSettled([
        service.claimItem("item", "dsp_1"),
        service.claimItem("item", "dsp_2"),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      expect(fulfilled).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it("requeues a timeout with its arrival time and a timeout mark", async () => {
    const { db, clock, service } = await setup();
    try {
      await service.admit(admit("item", "breakdown"));
      const arrived = (await service.listQueue()).items[0]?.arrived_at;
      await service.claimItem("item", "dsp_1");
      clock.advanceByMs(14_000);
      expect(await service.markTimedOut("item")).toBe(true);
      const item = (await service.listQueue()).items[0];
      expect(item?.state).toBe("QUEUED");
      expect(item?.timeout_count).toBe(1);
      expect(item?.arrived_at).toBe(arrived);
    } finally {
      await db.close();
    }
  });

  it("derives the wait estimate from closed handle time", async () => {
    const { db, clock, service } = await setup();
    try {
      await service.admit(admit("item", "breakdown"));
      clock.advanceByMs(180_000);
      expect(await service.closeItem("item")).toBe(true);
      expect((await service.listQueue()).averageHandleSeconds).toBe(180);
    } finally {
      await db.close();
    }
  });

  it("reaps stale claims back to the queue", async () => {
    const { db, clock, service } = await setup();
    try {
      await service.admit(admit("item", "breakdown"));
      await service.claimItem("item", "dsp_1");
      clock.advanceByMs(600_000);
      expect(await service.reapStaleClaims(300)).toBe(1);
      expect((await service.listQueue()).items[0]?.state).toBe("QUEUED");
    } finally {
      await db.close();
    }
  });
});
