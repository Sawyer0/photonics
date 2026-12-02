import type { CampaignSpec } from "@swarm-voice/contracts";
import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";

const SPEC: CampaignSpec = {
  campaign_id: "cmp_inv_06",
  plugin_id: "slot-hunt",
  goal: "Find earliest dental appointment",
  fan_in_mode: "FIRST_MATCH",
  commit_authority: "AUTO_COMMIT",
  hard_constraints: [{ field: "price", operator: "lte", value: 200 }],
  ranking_rules: [{ field: "price", direction: "asc", weight: 1 }],
  hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
  targets: [
    { id: "t1", name: "Clinic A", phone: "+14155550101" },
    { id: "t2", name: "Clinic B", phone: "+14155550102" },
  ],
  max_concurrency: 5,
};

describe("Invariant 06: Crash Replay Recovery", () => {
  it("reconstructs identical state, blackboard_version, and absolute UTC deadlines after clock advance", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z", 45);
    try {
      await harness.coordinator.createCampaign(SPEC);
      const afterFact = await harness.coordinator.reportFact({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_06:t1",
        facts: { price: 150 },
      });

      const lockResult = await harness.coordinator.requestCommitLock({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_06:t1",
        expectedBlackboardVersion: afterFact.blackboard_version,
      });
      if (!lockResult.granted) {
        throw new Error("Expected lock grant");
      }

      const callbackFireAt = "2026-12-02T12:15:00.000Z";
      await harness.coordinator.scheduleCallback({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_06:t2",
        fireAtIso: callbackFireAt,
        resumeAnchor: {
          turn_index: 3,
          summary: "Asked to call back at 12:15 UTC",
          captured_at: "2026-12-02T12:00:00.000Z",
        },
        reason: "FRONT_DESK_BUSY",
      });

      // Simulate crash + time passing before restart
      harness.clock.advanceByMs(10_000);
      const recoveredCoordinator = harness.reinstantiateCoordinator();
      const replayed = await recoveredCoordinator.replayCampaign(SPEC.campaign_id);

      expect(replayed.status).toBe("LOCKED");
      expect(replayed.blackboard_version).toBe(lockResult.blackboard.blackboard_version);
      expect(replayed.lock_state.lock_expires_at).toBe(lockResult.expires_at);

      const callbackTimer = replayed.pending_timers.find((t) => t.timer_type === "CALLBACK_DUE");
      expect(callbackTimer?.fire_at).toBe(callbackFireAt);
      expect(callbackTimer?.target_call_id).toBe("cmp_inv_06:t2");
    } finally {
      await harness.close();
    }
  });
});
