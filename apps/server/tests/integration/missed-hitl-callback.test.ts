import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";
import { HitlEscalatorService } from "../../src/modules/hitl-escalator/hitl-escalator.service.js";
import { TimerScheduler } from "../../src/modules/channel-router/timer-scheduler.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { CheckpointRepo } from "../../src/infra/db/repositories/checkpoint.repo.js";
import { HitlRepo } from "../../src/infra/db/repositories/hitl.repo.js";
import { HitlDialRepo } from "../../src/infra/db/repositories/hitl-dial.repo.js";

describe("Integration: Missed HITL callback flow", () => {
  it("handles hold -> 14s timeout -> AWAITING_USER_INFO -> Control Room answer -> hydrated callback", async () => {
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
        hitlDialRepo: new HitlDialRepo(),
        timerRepo,
        fromNumber: "+15550001111",
        twimlBaseUrl: "https://example.ngrok.io",
        statusCallbackUrl: "https://example.ngrok.io/status",
      });

      const bbInit = await harness.coordinator.createCampaign({
        campaign_id: "cmp_int_missed_hitl",
        plugin_id: "quote-swarm",
        goal: "Confirm brake pad quote",
        fan_in_mode: "FIRST_MATCH",
        commit_authority: "AUTO_COMMIT",
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: false },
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

      // 2. 14s timeout -> unhold + AWAITING_USER_INFO checkpoint, no outbound SMS
      harness.clock.advanceByMs(14_000);
      await hitl.checkRingTimeout(campaignId);

      const cpAfterTimeout = await harness.db.transaction((tx) =>
        checkpointRepo.findById(tx, "cmp_int_missed_hitl:t1"),
      );
      expect(cpAfterTimeout?.status).toBe("AWAITING_USER_INFO");
      expect(harness.twilio.sentSms).toHaveLength(0);

      // 3. Control Room supplies the missing fact
      await harness.coordinator.applyVerifiedUserFacts(campaignId, {
        vehicle_vin: "1HGCM82633A004352",
      });
      const bbAfterAnswer = await harness.coordinator.getBlackboard(campaignId);
      expect(bbAfterAnswer.verified_user_facts["vehicle_vin"]).toBe(
        "1HGCM82633A004352",
      );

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
      expect(callbackCampaigns.length).toBeGreaterThanOrEqual(1);
    } finally {
      await harness.close();
    }
  });
});
