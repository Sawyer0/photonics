import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";
import { WebhookIngestor } from "../../src/modules/channel-router/webhook-ingestor.js";
import { InboundRouter } from "../../src/modules/channel-router/inbound-router.js";
import { SmsFactParser } from "../../src/modules/channel-router/sms-fact-parser.js";
import { TimerScheduler } from "../../src/modules/channel-router/timer-scheduler.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { IdempotencyRepo } from "../../src/infra/db/repositories/idempotency.repo.js";
import { RoutingRepo } from "../../src/infra/db/repositories/routing.repo.js";

describe("Invariant 05: Webhook and timer idempotency", () => {
  it("deduplicates replayed status webhooks, SMS webhooks, and overlapping TimerScheduler ticks", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z");
    try {
      const timerRepo = new TimerRepo();
      const hitl = new HitlEscalatorService({
        db: harness.db,
        clock: harness.clock,
        logger: harness.logger,
        coordinator: harness.coordinator,
        twilio: harness.twilio,
        hitlRepo: new HitlRepo(),
        timerRepo,
        fromNumber: "+15550001111",
        twimlBaseUrl: "https://example.ngrok.io",
        statusCallbackUrl: "https://example.ngrok.io/status",
      });

      const bb = await harness.coordinator.createCampaign({
        campaign_id: "cmp_inv_05",
        plugin_id: "quote-swarm",
        goal: "Book service",
        fan_in_mode: "FIRST_MATCH",
        commit_authority: "AUTO_COMMIT",
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
        targets: [
          { id: "t1", name: "Garage", phone: "+15550002221" },
          { id: "t2", name: "Tire Shop", phone: "+15550002222" },
        ],
        max_concurrency: 2,
      });
      const campaignId = bb.campaign_id;

      const idempotencyRepo = new IdempotencyRepo();
      const ingestor = new WebhookIngestor({
        db: harness.db,
        clock: harness.clock,
        idempotencyRepo,
        coordinator: harness.coordinator,
        logger: harness.logger,
        random: () => 0,
      });

      const statusPayload = {
        CallSid: "CA_TEST_1",
        CallStatus: "no-answer",
        SequenceNumber: "1",
      };

      const context = {
        campaignId,
        targetCallId: "cmp_inv_05:t1",
        attemptCount: 1,
        expiresAtIso: "2026-12-02T13:00:00.000Z",
      };

      const firstStatus = await ingestor.ingestVoiceStatus(statusPayload, context);
      expect(firstStatus.duplicate).toBe(false);

      const secondStatus = await ingestor.ingestVoiceStatus(statusPayload, context);
      expect(secondStatus.duplicate).toBe(true);

      const anotherStatus = await ingestor.ingestVoiceStatus(
        {
          CallSid: "CA_TEST_2",
          CallStatus: "no-answer",
          SequenceNumber: "1",
        },
        { ...context, targetCallId: "cmp_inv_05:t2" },
      );
      expect(anotherStatus.duplicate).toBe(false);

      const routingRepo = new RoutingRepo();
      await harness.db.transaction((tx) =>
        routingRepo.upsertRoute(tx, {
          twilio_number: "+15550001111",
          remote_endpoint: "+15550009999",
          route_kind: "sms",
          campaign_id: campaignId,
          target_call_id: "cmp_inv_05:t1",
          expires_at: "2026-12-02T13:00:00.000Z",
          created_at: harness.clock.now().toISOString(),
        }),
      );
      const smsParser = new SmsFactParser({ logger: harness.logger });
      const inboundRouter = new InboundRouter({
        db: harness.db,
        clock: harness.clock,
        coordinator: harness.coordinator,
        webhookIngestor: ingestor,
        routingRepo,
        smsFactParser: smsParser,
        conversationRelayWsUrl: "wss://example.ngrok.io/ws",
        nearMissSmsApprovalEnabled: false,
        logger: harness.logger,
      });

      const smsPayload = {
        MessageSid: "SM_TEST_1",
        From: "+15550009999",
        To: "+15550001111",
        Body: "vehicle_vin: 1HGCM82633A004352",
      };

      const firstSms = await inboundRouter.routeInboundSms(smsPayload);
      expect(firstSms.duplicate).toBe(false);

      const secondSms = await inboundRouter.routeInboundSms(smsPayload);
      expect(secondSms.duplicate).toBe(true);
      expect(secondSms.routed).toBe(false);

      let callbackCount = 0;
      const scheduler = new TimerScheduler({
        db: harness.db,
        clock: harness.clock,
        timerRepo,
        coordinator: harness.coordinator,
        hitlEscalator: hitl,
        logger: harness.logger,
        onCallbackDue: async () => {
          callbackCount += 1;
        },
      });

      harness.clock.advanceByMs(60_000);
      const [tick1, tick2] = await Promise.all([scheduler.tick(), scheduler.tick()]);
      expect(tick1 + tick2).toBe(2);
      expect(callbackCount).toBe(2);
      const tick3 = await scheduler.tick();
      expect(tick3).toBe(0);
      expect(callbackCount).toBe(2);
    } finally {
      await harness.close();
    }
  });
});
