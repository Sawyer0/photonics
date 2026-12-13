import { describe, expect, it, vi } from "vitest";
import { FakeClock } from "../../src/infra/clock.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { DeskMessageRepo } from "../../src/infra/db/repositories/desk-message.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import {
  DeskThreadService,
  type DeskReplyRelay,
} from "../../src/modules/dispatcher-desk/desk-thread.service.js";
import { createMockLogger } from "../harness/channel-router-test-harness.js";

const NOW = "2026-12-12T12:00:00.000Z";

async function setup(relay?: DeskReplyRelay): Promise<{
  db: SqliteClient;
  service: DeskThreadService;
  queueRepo: EscalationQueueRepo;
}> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);
  const queueRepo = new EscalationQueueRepo();
  await queueRepo.enqueue(db, {
    id: "item_1",
    callId: "call_1",
    loadId: "LD-4412",
    driverId: "drv_1",
    reason: "breakdown",
    summary: "Truck is down",
    severity: "RED",
    arrivedAt: NOW,
    nowIso: NOW,
  });
  const service = new DeskThreadService({
    db,
    clock: new FakeClock(NOW),
    queueRepo,
    messageRepo: new DeskMessageRepo(),
    logger: createMockLogger(),
    ...(relay !== undefined ? { relay } : {}),
  });
  return { db, service, queueRepo };
}

describe("DeskThreadService", () => {
  it("records agent context in the item thread", async () => {
    const { db, service } = await setup();
    try {
      await service.postAgentContext("item_1", "Driver is held, load LD-4412.");
      const thread = await service.listThread("item_1");
      expect(thread).toHaveLength(1);
      expect(thread[0]?.author).toBe("AGENT");
      expect(thread[0]?.relay_outcome).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("relays a dispatcher ruling and records the outcome", async () => {
    const relay = { relay: vi.fn(async () => "DELIVERED" as const) };
    const { db, service } = await setup(relay);
    try {
      const message = await service.postDispatcherReply(
        "item_1",
        "Approved the tow; driver can proceed.",
      );
      expect(relay.relay).toHaveBeenCalledTimes(1);
      expect(relay.relay).toHaveBeenCalledWith(
        expect.objectContaining({ queueItemId: "item_1", driverId: "drv_1" }),
      );
      expect(message.relay_outcome).toBe("DELIVERED");
      const thread = await service.listThread("item_1");
      expect(thread[0]?.relay_outcome).toBe("DELIVERED");
    } finally {
      await db.close();
    }
  });

  it("records a failed relay instead of throwing", async () => {
    const relay: DeskReplyRelay = {
      relay: async () => {
        throw new Error("provider down");
      },
    };
    const { db, service } = await setup(relay);
    try {
      const message = await service.postDispatcherReply("item_1", "Proceed.");
      expect(message.relay_outcome).toBe("FAILED");
    } finally {
      await db.close();
    }
  });

  it("refuses credential-shaped thread bodies", async () => {
    const { db, service } = await setup();
    try {
      await expect(
        service.postAgentContext("item_1", "api_key=sk_live_123"),
      ).rejects.toThrow(/credentials/u);
    } finally {
      await db.close();
    }
  });

  it("refuses to post to a closed item", async () => {
    const { db, service, queueRepo } = await setup();
    try {
      await queueRepo.close(db, {
        itemId: "item_1",
        nowIso: NOW,
        handledSeconds: 30,
      });
      await expect(
        service.postAgentContext("item_1", "late note"),
      ).rejects.toThrow(/closed/u);
    } finally {
      await db.close();
    }
  });
});
