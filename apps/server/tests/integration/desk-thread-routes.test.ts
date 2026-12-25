import { afterEach, describe, expect, it } from "vitest";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { setupServer } from "../harness/http-api-test-harness.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) await close();
  }
});

async function seedItem(server: Awaited<ReturnType<typeof setupServer>>, id: string): Promise<void> {
  const nowIso = server.harness.clock.now().toISOString();
  await new EscalationQueueRepo().enqueue(server.harness.db, {
    id,
    callId: `call_${id}`,
    loadId: null,
    driverId: null,
    reason: "breakdown",
    summary: null,
    severity: "RED",
    arrivedAt: nowIso,
    nowIso,
  });
}

describe("desk thread routes (keyless)", () => {
  it("lists and posts dispatcher notes without auth", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedItem(server, "qi_1");

    const post = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/qi_1/thread",
      payload: { author: "DISPATCHER", body: "On it." },
    });
    expect(post.statusCode).toBe(201);

    const list = await server.app.inject({ method: "GET", url: "/v1/desk/queue/qi_1/thread" });
    expect(list.statusCode).toBe(200);
    const body = JSON.parse(list.body) as { messages: { author: string; body: string }[] };
    expect(body.messages[0]).toMatchObject({ author: "DISPATCHER", body: "On it." });
  });

  it("rejects agent posts from the desk route", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await seedItem(server, "qi_2");

    const post = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/qi_2/thread",
      payload: { author: "AGENT", body: "nope" },
    });
    expect(post.statusCode).toBe(400);
  });
});
