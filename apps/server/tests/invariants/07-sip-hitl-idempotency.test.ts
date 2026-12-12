import { describe, expect, it } from "vitest";
import { HitlDialRepo } from "../../src/infra/db/repositories/hitl-dial.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { createTestHarness } from "../harness/test-harness.js";

const SIP_DISPATCHER = "sip:dispatcher@pbx.example.com";

describe("Invariant 07: SIP-originated HITL is idempotent and never double-rings", () => {
  it("coalesces simultaneous SIP escalations into one dispatcher dial", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z");
    try {
      const hitl = new HitlEscalatorService({
        db: harness.db,
        clock: harness.clock,
        logger: harness.logger,
        coordinator: harness.coordinator,
        twilio: harness.twilio,
        hitlRepo: new HitlRepo(),
        hitlDialRepo: new HitlDialRepo(),
        timerRepo: new TimerRepo(),
        fromNumber: "+15550001111",
        twimlBaseUrl: "https://example.ngrok.io",
        statusCallbackUrl: "https://example.ngrok.io/status",
      });
      const blackboard = await harness.coordinator.createCampaign({
        campaign_id: "cmp_inv_07",
        plugin_id: "quote-swarm",
        goal: "Check tire stock",
        fan_in_mode: "FIRST_MATCH",
        commit_authority: "AUTO_COMMIT",
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, sms_fallback: true },
        targets: [
          { id: "t1", name: "Shop A", phone: "+15550002221" },
          { id: "t2", name: "Shop B", phone: "+15550002222" },
        ],
        max_concurrency: 2,
      });
      const campaignId = blackboard.campaign_id;

      const escalate = (targetCallId: string, conferenceSid: string, businessCallSid: string) =>
        hitl.escalate({
          campaignId,
          targetCallId,
          conferenceSid,
          businessCallSid,
          userEndpoint: SIP_DISPATCHER,
          allowHoldAndCallUser: true,
          missingFactKeys: ["vehicle_vin"],
          questionForUser: "What is your vehicle VIN?",
        });

      const [first, second] = await Promise.all([
        escalate("cmp_inv_07:t1", "CF_1", "CA_1"),
        escalate("cmp_inv_07:t2", "CF_2", "CA_2"),
      ]);
      const third = await escalate("cmp_inv_07:t1", "CF_1", "CA_1");

      expect(first.coalesced).toBe(false);
      expect(second.coalesced).toBe(true);
      expect(third.coalesced).toBe(true);
      const dispatcherDials = harness.twilio.outboundCalls.filter(
        (call) => call.to === SIP_DISPATCHER,
      );
      expect(dispatcherDials).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });
});
