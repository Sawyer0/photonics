import { afterEach, describe, expect, it } from "vitest";
import type { DbTransaction } from "../../src/infra/db/client.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import {
  TEST_API_KEY,
  setupServer,
} from "../harness/http-api-test-harness.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) {
      await close();
    }
  }
});

const NOW = "2026-12-12T12:00:00.000Z";

async function seedItem(db: DbTransaction): Promise<void> {
  const queueRepo = new EscalationQueueRepo();
  await queueRepo.enqueue(db, {
    id: "item_1",
    callId: "call_1",
    loadId: null,
    driverId: null,
    reason: "breakdown",
    summary: null,
    severity: "RED",
    arrivedAt: NOW,
    nowIso: NOW,
  });
}

describe("desk thread routes", () => {
  it("rejects unauthenticated reads", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedItem(server.harness.db);
    const response = await server.app.inject({
      method: "GET",
      url: "/v1/desk/queue/item_1/thread",
    });
    expect(response.statusCode).toBe(401);
  });

  it("posts agent context and a dispatcher reply, then lists them", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedItem(server.harness.db);
    const headers = { authorization: `Bearer ${TEST_API_KEY}` };

    const agent = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/item_1/thread",
      headers,
      payload: { author: "AGENT", body: "Driver is held on the line." },
    });
    expect(agent.statusCode).toBe(201);

    const dispatcher = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/item_1/thread",
      headers,
      payload: { author: "DISPATCHER", body: "Approve the tow." },
    });
    expect(dispatcher.statusCode).toBe(201);

    const thread = await server.app.inject({
      method: "GET",
      url: "/v1/desk/queue/item_1/thread",
      headers,
    });
    expect(thread.statusCode).toBe(200);
    const parsed = JSON.parse(thread.body) as { messages: unknown[] };
    expect(parsed.messages).toHaveLength(2);
  });

  it("rejects a malformed message body", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedItem(server.harness.db);
    const response = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/item_1/thread",
      headers: { authorization: `Bearer ${TEST_API_KEY}` },
      payload: { author: "AGENT", body: "" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("returns 409 for an unknown item", async () => {
    const server = await setupServer();
    closers.push(server.close);
    const response = await server.app.inject({
      method: "GET",
      url: "/v1/desk/queue/missing/thread",
      headers: { authorization: `Bearer ${TEST_API_KEY}` },
    });
    expect(response.statusCode).toBe(409);
  });
});
