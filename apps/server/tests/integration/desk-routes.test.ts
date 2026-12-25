import { afterEach, describe, expect, it } from "vitest";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import { setupServer, type HttpApiTestServer } from "../harness/http-api-test-harness.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) await close();
  }
});

function windowEnd(nowIso: string): string {
  return new Date(Date.parse(nowIso) + 12 * 60 * 60 * 1000).toISOString();
}

async function addDispatcher(server: HttpApiTestServer, id: string, state: "ON_SHIFT" | "OFF_SHIFT" = "ON_SHIFT"): Promise<void> {
  const nowIso = server.harness.clock.now().toISOString();
  const repo = new DispatcherRepo();
  await repo.upsert(server.harness.db, {
    id,
    userKey: id,
    displayName: `Dispatcher ${id}`,
    laneSet: ["West"],
    nowIso,
  });
  await repo.setShiftState(server.harness.db, {
    dispatcherId: id,
    state,
    nowIso,
    windowEndIso: windowEnd(nowIso),
    newShiftId: `shift_${id}`,
  });
}

async function addItem(server: HttpApiTestServer, id: string, reason = "breakdown"): Promise<void> {
  const nowIso = server.harness.clock.now().toISOString();
  await new EscalationQueueRepo().enqueue(server.harness.db, {
    id,
    callId: `call_${id}`,
    loadId: null,
    driverId: null,
    reason,
    summary: null,
    severity: reason === "breakdown" ? "RED" : "AMBER",
    arrivedAt: nowIso,
    nowIso,
  });
}

describe("desk routes (judge-operated)", () => {
  it("lists queue without auth and returns on-shift strip + ranked items", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await addDispatcher(server, "dsp_1");
    await addItem(server, "amber_1", "broker_dispute");
    await addItem(server, "red_1", "breakdown");

    const response = await server.app.inject({ method: "GET", url: "/v1/desk/queue" });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      on_shift: { id: string }[];
      items: { id: string }[];
    };
    expect(body.on_shift.map((entry) => entry.id)).toEqual(["dsp_1"]);
    expect(body.items.map((entry) => entry.id)).toEqual(["red_1", "amber_1"]);
  });

  it("toggles dispatcher shift with no retarget payload", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await addDispatcher(server, "dsp_1", "ON_SHIFT");

    const response = await server.app.inject({
      method: "POST",
      url: "/v1/desk/dispatchers/dsp_1/shift",
      payload: { state: "OFF_SHIFT" },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { dispatcher: { shift_state: string }; retargeted_items?: unknown };
    expect(body.dispatcher.shift_state).toBe("OFF_SHIFT");
    expect(body.retargeted_items).toBeUndefined();
  });

  it("returns no active round when none started", async () => {
    const server = await setupServer();
    closers.push(server.close);
    const response = await server.app.inject({ method: "GET", url: "/v1/desk/rounds/active" });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { round: unknown };
    expect(body.round).toBeNull();
  });
});
