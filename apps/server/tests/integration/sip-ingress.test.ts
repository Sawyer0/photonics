import { afterEach, describe, expect, it } from "vitest";
import { RoutingRepo } from "../../src/infra/db/repositories/routing.repo.js";
import { UserEndpointRepo } from "../../src/infra/db/repositories/user-endpoint.repo.js";
import { setupServer, signTwilioParams } from "../harness/http-api-test-harness.js";

const SIP_FROM = "sip:dispatcher@pbx.example.com";
const TWILIO_NUMBER = "+15550000001";

describe("SIP trunk ingress", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it("resolves a SIP From to one dispatcher endpoint and one escalation target", async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;
    const blackboard = await harness.coordinator.createCampaign({
      campaign_id: "cmp_sip_1",
      plugin_id: "appointment_booking",
      goal: "Book dental cleaning",
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: { ring_timeout_ms: 14000, sms_fallback: true },
      targets: [{ id: "t1", name: "Smile Dental", phone: "+15551112222" }],
      max_concurrency: 1,
      fan_in_mode: "FIRST_MATCH",
      commit_authority: "AUTO_COMMIT",
    });
    const campaignId = blackboard.campaign_id;
    const targetCallId = `${campaignId}:t1`;
    await harness.db.transaction(async (tx) => {
      await new UserEndpointRepo().upsert(tx, {
        id: "ue_sip_1",
        userKey: "dispatcher_1",
        kind: "sip",
        address: SIP_FROM,
        createdAt: "2026-12-02T12:00:00.000Z",
      });
      await new RoutingRepo().upsertRoute(tx, {
        twilio_number: TWILIO_NUMBER,
        remote_endpoint: SIP_FROM,
        route_role: "USER_HITL",
        route_kind: "voice",
        campaign_id: campaignId,
        target_call_id: targetCallId,
        expires_at: "2099-12-02T12:00:00.000Z",
        created_at: "2026-12-02T12:00:00.000Z",
      });
    });

    const params = { From: SIP_FROM, To: TWILIO_NUMBER, CallSid: "CA_SIP_1" };
    const response = await app.inject({
      method: "POST",
      url: "/v1/webhooks/twilio/voice",
      headers: {
        "x-twilio-signature": signTwilioParams(
          "/v1/webhooks/twilio/voice",
          params,
        ),
      },
      payload: params,
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('name="actorMode" value="USER_HITL"');
    expect(response.body).toContain(`name="targetCallId" value="${targetCallId}"`);

    const escalations = await harness.db.query<{ target_call_id: string }>(
      `SELECT target_call_id FROM caller_id_routes
       WHERE remote_endpoint = $1 AND route_role = 'USER_HITL'`,
      [SIP_FROM],
    );
    expect(escalations).toHaveLength(1);
  });

  it("rejects an unsigned request that claims a dispatcher From", async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const response = await server.app.inject({
      method: "POST",
      url: "/v1/webhooks/twilio/voice",
      payload: { From: SIP_FROM, To: TWILIO_NUMBER, CallSid: "CA_FORGED" },
    });
    expect(response.statusCode).toBe(401);
  });
});
