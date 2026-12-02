import type { CampaignSpec } from "@swarm-voice/contracts";
import { describe, expect, it } from "vitest";
import { LockConflictError } from "../../src/infra/errors.js";
import { createTestHarness } from "../harness/test-harness.js";

const SPEC: CampaignSpec = {
  campaign_id: "cmp_inv_01",
  plugin_id: "quote-swarm",
  goal: "Book cheapest oil change",
  fan_in_mode: "FIRST_MATCH",
  commit_authority: "AUTO_COMMIT",
  hard_constraints: [{ field: "price", operator: "lte", value: 120 }],
  ranking_rules: [{ field: "price", direction: "asc", weight: 1 }],
  hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
  targets: [
    { id: "t1", name: "Shop One", phone: "+14155550101" },
    { id: "t2", name: "Shop Two", phone: "+14155550102" },
  ],
  max_concurrency: 5,
};

describe("Invariant 01: Zero Double-Booking", () => {
  it("grants exactly one commit lock on concurrent requests and rejects zombie confirmCommit after lease expiry", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z", 45);
    try {
      const initial = await harness.coordinator.createCampaign(SPEC);

      const [res1, res2] = await Promise.all([
        harness.coordinator.requestCommitLock({
          campaignId: SPEC.campaign_id,
          targetCallId: "cmp_inv_01:t1",
          expectedBlackboardVersion: initial.blackboard_version,
        }),
        harness.coordinator.requestCommitLock({
          campaignId: SPEC.campaign_id,
          targetCallId: "cmp_inv_01:t2",
          expectedBlackboardVersion: initial.blackboard_version,
        }),
      ]);

      const granted = [res1, res2].filter((r) => r.granted);
      const rejected = [res1, res2].filter((r) => !r.granted);

      expect(granted).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.blackboard.lock_state.status).toBe("LOCKED");
      expect(rejected[0]?.blackboard.blackboard_version).toBe(1);

      const firstGrant = granted[0];
      if (firstGrant === undefined || !firstGrant.granted) {
        throw new Error("Expected one granted lock");
      }

      // Advance FakeClock past 45s lease expiry so runner-up can reclaim
      harness.clock.advanceByMs(46_000);

      const reclaim = await harness.coordinator.requestCommitLock({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_01:t2",
        expectedBlackboardVersion: firstGrant.blackboard.blackboard_version,
      });
      expect(reclaim.granted).toBe(true);

      // Zombie confirmCommit with expired/superseded lease_token must fail
      await expect(
        harness.coordinator.confirmCommit({
          campaignId: SPEC.campaign_id,
          targetCallId: "cmp_inv_01:t1",
          leaseToken: firstGrant.lease_token,
        }),
      ).rejects.toThrow(LockConflictError);

      if (!reclaim.granted) {
        throw new Error("Expected reclaim to succeed");
      }
      const booked = await harness.coordinator.confirmCommit({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_01:t2",
        leaseToken: reclaim.lease_token,
        confirmationRef: "CONF-999",
      });
      expect(booked.status).toBe("BOOKED");
    } finally {
      await harness.close();
    }
  });
});
