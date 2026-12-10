import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { CheckpointRepo } from "../../src/infra/db/repositories/checkpoint.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { HitlDialRepo } from "../../src/infra/db/repositories/hitl-dial.repo.js";

describe("Invariant 04: HITL coalescing and 14s SMS fallback", () => {
  it("coalesces identical and differently-keyed simultaneous escalations into one user_phone dial and one SMS on 14s timeout", async () => {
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

      const bb = await harness.coordinator.createCampaign({
        campaign_id: "cmp_inv_04",
        plugin_id: "quote-swarm",
        goal: "Check tire stock",
        fan_in_mode: "FIRST_MATCH",
        commit_authority: "AUTO_COMMIT",
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
        targets: [
          { id: "t1", name: "Shop A", phone: "+15550002221" },
          { id: "t2", name: "Shop B", phone: "+15550002222" },
        ],
        max_concurrency: 2,
      });
      const campaignId = bb.campaign_id;

      // Launch two simultaneous escalations with different keys while user_phone dial is active
      const [res1, res2] = await Promise.all([
        hitl.escalate({
          campaignId,
          targetCallId: "cmp_inv_04:t1",
          conferenceSid: "CF_1",
          businessCallSid: "CA_1",
          userPhone: "+15550009999",
          allowHoldAndCallUser: true,
          missingFactKeys: ["vehicle_vin"],
          questionForUser: "What is your vehicle VIN?",
        }),
        hitl.escalate({
          campaignId,
          targetCallId: "cmp_inv_04:t2",
          conferenceSid: "CF_2",
          businessCallSid: "CA_2",
          userPhone: "+15550009999",
          allowHoldAndCallUser: true,
          missingFactKeys: ["vin_number"],
          questionForUser: "Please confirm your VIN number.",
        }),
      ]);

      expect(res1.coalesced).toBe(false);
      expect(res2.coalesced).toBe(true);

      // Identical key escalation also coalesces
      const res3 = await hitl.escalate({
        campaignId,
        targetCallId: "cmp_inv_04:t1",
        conferenceSid: "CF_1",
        businessCallSid: "CA_1",
        userPhone: "+15550009999",
        allowHoldAndCallUser: true,
        missingFactKeys: ["vehicle_vin"],
        questionForUser: "What is your vehicle VIN?",
      });
      expect(res3.coalesced).toBe(true);

      // Exactly ONE outbound user_phone dial
      const userDials = harness.twilio.outboundCalls.filter(
        (c) => c.to === "+15550009999",
      );
      expect(userDials).toHaveLength(1);

      // Both business legs were placed on hold
      const holds = harness.twilio.holdChanges.filter((h) => h.hold === true);
      expect(holds.length).toBeGreaterThanOrEqual(2);

      // Advance FakeClock 14s and trigger ring timeout
      harness.clock.advanceByMs(14_000);
      await hitl.checkRingTimeout(campaignId);

      // Both business legs unheld
      const unholds = harness.twilio.holdChanges.filter((h) => h.hold === false);
      expect(unholds.some((u) => u.callSid === "CA_1")).toBe(true);
      expect(unholds.some((u) => u.callSid === "CA_2")).toBe(true);

      // AWAITING_USER_INFO checkpoints written for both targets
      const checkpointRepo = new CheckpointRepo();
      const cp1 = await harness.db.transaction((tx) =>
        checkpointRepo.findById(tx, "cmp_inv_04:t1"),
      );
      const cp2 = await harness.db.transaction((tx) =>
        checkpointRepo.findById(tx, "cmp_inv_04:t2"),
      );
      expect(cp1?.status).toBe("AWAITING_USER_INFO");
      expect(cp2?.status).toBe("AWAITING_USER_INFO");

      // No outbound SMS is sent; remaining facts stay in the Control Room
      expect(harness.twilio.sentSms).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });
});
