import { afterEach, describe, expect, it } from "vitest";
import { DispatcherRepo } from "../../src/infra/db/repositories/dispatcher.repo.js";
import { EscalationQueueRepo } from "../../src/infra/db/repositories/escalation-queue.repo.js";
import {
  TEST_API_KEY,
  setupServer,
  type HttpApiTestServer,
} from "../harness/http-api-test-harness.js";

const closers: Array<() => Promise<void>> = [];
const headers = { authorization: `Bearer ${TEST_API_KEY}` };

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop();
    if (close !== undefined) {
      await close();
    }
  }
});

function windowEnd(nowIso: string): string {
  return new Date(Date.parse(nowIso) + 12 * 60 * 60 * 1000).toISOString();
}

async function addDispatcher(server: HttpApiTestServer, id: string): Promise<void> {
  const nowIso = server.harness.clock.now().toISOString();
  await server.harness.db.execute(
    `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
     VALUES ($1, $2, 'sip', $3, $4)`,
    [`ue_${id}`, id, `sip:${id}@desk.example.com`, nowIso],
  );
  const repo = new DispatcherRepo();
  await repo.upsert(server.harness.db, {
    id,
    userKey: id,
    displayName: `Dispatcher ${id}`,
    laneSet: ["West"],
    deskEndpointId: `ue_${id}`,
    cellEndpointId: null,
    nowIso,
  });
  await repo.setShiftState(server.harness.db, {
    dispatcherId: id,
    state: "ON_SHIFT",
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

describe("desk queue routes", () => {
  it("lists the on-shift strip and ranked queue", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await addDispatcher(server, "dsp_1");
    await addItem(server, "amber_1", "broker_dispute");
    await addItem(server, "red_1", "breakdown");

    const response = await server.app.inject({
      method: "GET",
      url: "/v1/desk/queue",
      headers,
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      on_shift: { id: string }[];
      items: { id: string }[];
    };
    expect(body.on_shift.map((entry) => entry.id)).toEqual(["dsp_1"]);
    expect(body.items.map((entry) => entry.id)).toEqual(["red_1", "amber_1"]);
  });

  it("refuses a second take for a busy dispatcher", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await addDispatcher(server, "dsp_1");
    await addItem(server, "item_1");
    await addItem(server, "item_2");

    const first = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/item_1/take",
      headers,
      payload: { dispatcher_id: "dsp_1" },
    });
    expect(first.statusCode).toBe(200);

    const second = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/item_2/take",
      headers,
      payload: { dispatcher_id: "dsp_1" },
    });
    expect(second.statusCode).toBe(409);
  });

  it("re-targets the queue when a dispatcher toggles off shift", async () => {
    const server = await setupServer();
    closers.push(server.close);
    await addDispatcher(server, "dsp_1");
    await addDispatcher(server, "dsp_2");
    await addItem(server, "item_1");

    const response = await server.app.inject({
      method: "POST",
      url: "/v1/desk/dispatchers/dsp_1/shift",
      headers,
      payload: { state: "OFF_SHIFT" },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      dispatcher: { shift_state: string };
      retargeted_items: number;
    };
    expect(body.dispatcher.shift_state).toBe("OFF_SHIFT");
    expect(body.retargeted_items).toBe(1);
  });

  it("schedules a real callback timer for a campaign-linked item", async () => {
    const server = await setupServer();
    closers.push(server.close);
    server.harness.llm.enqueueStructuredResponse({
      hard_constraints: [],
      ranking_rules: [],
      stt_hints: [],
    });
    const created = await server.app.inject({
      method: "POST",
      url: "/v1/swarms",
      headers: { ...headers, "idempotency-key": "desk-callback-1" },
      payload: {
        plugin_id: "appointment_booking",
        goal: "Book a haircut tomorrow afternoon",
        targets: [{ id: "call_1", name: "Salon A", phone: "+15551112222" }],
        hitl_policy: {
          mode: "CALL_OR_SMS",
          ring_timeout_sec: 14,
          allow_proactive_sms: true,
        },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const campaign = JSON.parse(created.body) as { campaign_id: string };
    const calls = await server.harness.db.query<{ target_call_id: string }>(
      `SELECT target_call_id FROM call_checkpoints WHERE campaign_id = $1`,
      [campaign.campaign_id],
    );
    const callId = calls[0]?.target_call_id;
    expect(callId).toBeDefined();
    await new EscalationQueueRepo().enqueue(server.harness.db, {
      id: "cb_item",
      callId: callId ?? "",
      campaignId: campaign.campaign_id,
      loadId: null,
      driverId: null,
      reason: "breakdown",
      summary: null,
      severity: "RED",
      arrivedAt: server.harness.clock.now().toISOString(),
      nowIso: server.harness.clock.now().toISOString(),
    });
    const fireAt = new Date(
      server.harness.clock.nowMs() + 10 * 60 * 1000,
    ).toISOString();
    const response = await server.app.inject({
      method: "POST",
      url: "/v1/desk/queue/cb_item/callback",
      headers,
      payload: { fire_at: fireAt },
    });
    expect(response.statusCode, response.body).toBe(200);
    const timers = await server.harness.db.query<{ timer_type: string }>(
      `SELECT timer_type FROM scheduled_timers WHERE campaign_id = $1`,
      [campaign.campaign_id],
    );
    expect(timers.some((timer) => timer.timer_type === "CALLBACK_DUE")).toBe(true);
  });
});

describe("driver roster routes", () => {
  it("adds, lists, rejects a duplicate, and removes a driver", async () => {
    const server = await setupServer();
    closers.push(server.close);

    const created = await server.app.inject({
      method: "POST",
      url: "/v1/desk/drivers",
      headers,
      payload: {
        phone: "+1 (555) 000-2001",
        display_name: "Marcus Hill",
        load_id: "LD-4412",
        lane: "Northeast",
      },
    });
    expect(created.statusCode).toBe(201);
    const driver = JSON.parse(created.body) as { id: string; phone_e164: string };
    expect(driver.phone_e164).toBe("+15550002001");

    const duplicate = await server.app.inject({
      method: "POST",
      url: "/v1/desk/drivers",
      headers,
      payload: { phone: "+15550002001", display_name: "Someone Else" },
    });
    expect(duplicate.statusCode).toBe(409);

    const listed = await server.app.inject({
      method: "GET",
      url: "/v1/desk/drivers",
      headers,
    });
    expect(JSON.parse(listed.body)).toMatchObject({ drivers: [{ id: driver.id }] });

    const removed = await server.app.inject({
      method: "DELETE",
      url: `/v1/desk/drivers/${driver.id}`,
      headers,
    });
    expect(removed.statusCode).toBe(204);
  });

  it("rejects a malformed phone number", async () => {
    const server = await setupServer();
    closers.push(server.close);
    const response = await server.app.inject({
      method: "POST",
      url: "/v1/desk/drivers",
      headers,
      payload: { phone: "not-a-number", display_name: "Nobody" },
    });
    expect(response.statusCode).toBe(400);
  });
});
