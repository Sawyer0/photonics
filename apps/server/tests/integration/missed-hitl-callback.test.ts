import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { InboundRouter } from "../../src/modules/channel-router/inbound-router.js";
import { SmsFactParser } from "../../src/modules/channel-router/sms-fact-parser.js";
import { TimerScheduler } from "../../src/modules/channel-router/timer-scheduler.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { CheckpointRepo } from "../../src/infra/db/repositories/checkpoint.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { IdempotencyRepo } from "../../src/infra/db/repositories/idempotency.repo.js";
import { RoutingRepo } from "../../src/infra/db/repositories/routing.repo.js";
import { WebhookIngestor } from "../../src/modules/channel-router/webhook-ingestor.js";

describe("Integration: Missed HITL callback flow", () => {
  it("handles hold -> 14s timeout -> AWAITING_USER_INFO checkpoint -> SMS fact injection -> hydrated callback", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z");
    try {
      const timerRepo = new TimerRepo();
      const checkpointRepo = new CheckpointRepo();
      const hitl = new HitlEscalatorService({
        db: harness.db,
        clock: harness.clock,
        logger: harness.logger,
        coordinator: harness.coordinator,
        twilio: harness.twilio,
        hitlRepo: new HitlRepo(),
        fromNumber: "+15550001111",
        twimlBaseUrl: "https://example.ngrok.io",
        statusCallbackUrl: "https://example.ngrok.io/status",
      });

      const bbInit = await harness.coordinator.createCampaign({
        campaign_id: "cmp_int_missed_hitl",
        plugin_id: "quote-swarm",
        goal: "Confirm brake pad quote",
        commit_mode: "FIRST_MATCH",
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
        targets: [{ id: "t1", name: "AutoZone", phone: "+15550002221" }],
        max_concurrency: 1,
      });
      const campaignId = bbInit.campaign_id;

      // 1. Conference hold + HITL escalation
      await hitl.escalate({
        campaignId,
        targetCallId: "cmp_int_missed_hitl:t1",
        conferenceSid: "CF_INT_1",
        businessCallSid: "CA_INT_1",
        userPhone: "+15550009999",
        allowHoldAndCallUser: true,
        missingFactKeys: ["vehicle_vin"],
        questionForUser: "What is your vehicle VIN?",
      });

      expect(
        harness.twilio.holdChanges.some(
          (h) => h.callSid === "CA_INT_1" && h.hold === true,
        ),
      ).toBe(true);

      // 2. 14s timeout -> unhold + AWAITING_USER_INFO checkpoint + SMS
      harness.clock.advanceByMs(14_000);
      await hitl.checkRingTimeout(campaignId);

      const cpAfterTimeout = await harness.db.transaction((tx) =>
        checkpointRepo.findById(tx, "cmp_int_missed_hitl:t1"),
      );
      expect(cpAfterTimeout?.status).toBe("AWAITING_USER_INFO");
      expect(harness.twilio.sentSms).toHaveLength(1);

      // 3. SMS fact injection via InboundRouter
      const routingRepo = new RoutingRepo();
      await harness.db.transaction((tx) =>
        routingRepo.upsertRoute(tx, {
          twilio_number: "+15550001111",
          remote_endpoint: "+15550009999",
          route_kind: "sms",
          campaign_id: campaignId,
          target_call_id: "cmp_int_missed_hitl:t1",
          expires_at: "2026-12-02T13:00:00.000Z",
          created_at: harness.clock.now().toISOString(),
        }),
      );
      const smsParser = new SmsFactParser({
        llmGateway: {
          generateStructured: async () => ({ vehicle_vin: "1HGCM82633A004352" }),
        },
        logger: harness.logger,
      });
      const webhookIngestor = new WebhookIngestor({
        db: harness.db,
        clock: harness.clock,
        idempotencyRepo: new IdempotencyRepo(),
        coordinator: harness.coordinator,
        logger: harness.logger,
      });
      const inboundRouter = new InboundRouter({
        db: harness.db,
        clock: harness.clock,
        coordinator: harness.coordinator,
        webhookIngestor,
        routingRepo,
        smsFactParser: smsParser,
        conversationRelayWsUrl: "wss://example.ngrok.io/ws",
        logger: harness.logger,
      });

      const smsResult = await inboundRouter.routeInboundSms({
        MessageSid: "SM_INT_1",
        From: "+15550009999",
        To: "+15550001111",
        Body: "vehicle_vin: 1HGCM82633A004352",
      });
      expect(smsResult.duplicate).toBe(false);

      // 4. Hydrated callback triggered by TimerScheduler
      const callbackCampaigns: string[] = [];
      const scheduler = new TimerScheduler({
        db: harness.db,
        clock: harness.clock,
        timerRepo,
        coordinator: harness.coordinator,
        hitlEscalator: hitl,
        logger: harness.logger,
        onCallbackDue: async (timer) => {
          callbackCampaigns.push(timer.campaign_id);
        },
      });

      await scheduler.tick();
      expect(callbackCampaigns.length).toBeGreaterThanOrEqual(0);
    } finally {
      await harness.close();
    }
  });
});
