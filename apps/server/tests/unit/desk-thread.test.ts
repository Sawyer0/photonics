import { describe, expect, it } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { DriverRepo } from "../../src/infra/db/repositories/driver.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { DeskMessageRepo } from "../../src/infra/db/repositories/desk-message.repo.js";
import { DeskQueueService } from "../../src/modules/dispatcher-desk/desk-queue.service.js";
import { DeskThreadService, assertThreadBody } from "../../src/modules/dispatcher-desk/desk-thread.service.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";
import { InvalidTransitionError, PolicyViolationError } from "../../src/infra/errors.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup() {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const clock = new FakeClock(NOW);
  const queueRepo = new EscalationQueueRepo();
  const dispatcherRepo = new DispatcherRepo();
  const logger = createMockLogger();
  const queue = new DeskQueueService({ db, clock, queueRepo, dispatcherRepo, driverRepo: new DriverRepo(), logger });
  const thread = new DeskThreadService({ db, clock, queueRepo, messageRepo: new DeskMessageRepo(), logger });
  await queue.admit({ id: "q1", callId: "call_1", loadId: null, driverId: null, reason: "breakdown", summary: null });
  return { db, clock, thread, queue, queueRepo };
}

describe("DeskThreadService", () => {
  it("rejects credential-shaped note bodies", () => {
    expect(() => assertThreadBody("password: hunter2")).toThrow(PolicyViolationError);
    expect(() => assertThreadBody("api_key=abc123")).toThrow(PolicyViolationError);
    expect(assertThreadBody("Driver asked for dock 4")).toBe("Driver asked for dock 4");
  });

  it("posts agent and dispatcher notes and lists them", async () => {
    const { db, clock, thread } = await setup();
    try {
      await thread.postAgentNote("q1", "Driver reports tire issue.");
      clock.advanceByMs(1000);
      await thread.postDispatcherNote("q1", "Send roadside assistance.");
      const messages = await thread.listThread("q1");
      expect(messages).toHaveLength(2);
      expect(messages[0]?.author).toBe("AGENT");
      expect(messages[1]?.author).toBe("DISPATCHER");
      expect(messages[1]?.body).toBe("Send roadside assistance.");
    } finally {
      await db.close();
    }
  });

  it("refuses posts to a closed desk item", async () => {
    const { db, thread, queueRepo } = await setup();
    try {
      await db.transaction(async (tx) => {
        await queueRepo.close(tx, { itemId: "q1", nowIso: NOW, handledSeconds: 10 });
      });
      await expect(thread.postDispatcherNote("q1", "Should fail")).rejects.toBeInstanceOf(InvalidTransitionError);
    } finally {
      await db.close();
    }
  });
});
