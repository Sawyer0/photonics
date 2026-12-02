import type { CampaignSpec } from "@swarm-voice/contracts";
import { describe, expect, it } from "vitest";
import { createTestHarness } from "../harness/test-harness.js";

const SPEC: CampaignSpec = {
  campaign_id: "cmp_inv_02",
  plugin_id: "quote-swarm",
  goal: "Book cheapest tire rotation",
  fan_in_mode: "FIRST_MATCH",
  commit_authority: "AUTO_COMMIT",
  hard_constraints: [{ field: "price", operator: "lte", value: 100 }],
  ranking_rules: [{ field: "price", direction: "asc", weight: 1 }],
  hitl_policy: { ring_timeout_ms: 14000, coalesce_window_ms: 2000, sms_fallback: true },
  targets: [
    { id: "t1", name: "Shop One", phone: "+14155550101" },
    { id: "t2", name: "Shop Two", phone: "+14155550102" },
  ],
  max_concurrency: 5,
};

describe("Invariant 02: Stale Blackboard Rejection & Swarm-Relevant Versioning", () => {
  it("rejects stale blackboard_version on requestCommitLock and does not increment version on counterparty_type", async () => {
    const harness = await createTestHarness("2026-12-02T12:00:00.000Z");
    try {
      const initial = await harness.coordinator.createCampaign(SPEC);
      expect(initial.blackboard_version).toBe(0);

      // Local-only metadata (counterparty_type with empty facts) must NOT increment blackboard_version
      const afterLocalMeta = await harness.coordinator.reportFact({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_02:t1",
        facts: {},
        counterpartyType: "HUMAN",
      });
      expect(afterLocalMeta.blackboard_version).toBe(0);

      // Swarm-relevant fact update increments blackboard_version to 1
      const afterFact = await harness.coordinator.reportFact({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_02:t1",
        facts: { price: 80 },
      });
      expect(afterFact.blackboard_version).toBe(1);

      // Stale requestCommitLock with version 0 must be rejected with fresh version 1
      const staleResult = await harness.coordinator.requestCommitLock({
        campaignId: SPEC.campaign_id,
        targetCallId: "cmp_inv_02:t2",
        expectedBlackboardVersion: 0,
      });
      expect(staleResult.granted).toBe(false);
      expect(staleResult.blackboard.blackboard_version).toBe(1);
    } finally {
      await harness.close();
    }
  });
});
