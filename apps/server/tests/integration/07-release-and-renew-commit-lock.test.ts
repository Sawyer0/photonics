import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestHarness, type TestHarness } from "../harness/test-harness.js";
import { CampaignSpecSchema, type CampaignSpec } from "@swarm-voice/contracts";

function makeSpec(id: string): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: id,
    plugin_id: "auto_negotiation",
    goal: "Lease lifecycle test",
    hard_constraints: [
      { field: "price", operator: "lte", value: 500, unit: "USD" },
    ],
    ranking_rules: [{ field: "price", direction: "asc", weight: 1 }],
    fan_in_mode: "FIRST_MATCH",
    commit_authority: "AUTO_COMMIT",
    targets: [
      { id: "t1", name: "Shop A", phone: "+14155550101" },
      { id: "t2", name: "Shop B", phone: "+14155550102" },
    ],
    hitl_policy: {
      user_phone: "+14155550199",
      ring_timeout_sec: 14,
      escalation_triggers: ["USER_APPROVAL_REQUIRED"],
      max_escalations_per_campaign: 3,
    },
    call_policy: {
      max_attempts_per_target: 2,
      retry_backoff_sec: 60,
      calling_window_start_local: "00:00",
      calling_window_end_local: "23:59",
      calling_window_timezone: "America/Los_Angeles",
    },
  });
}

describe("07: Commit lease renewal and early release", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  it("renews an active lease every 20s, caps at 180s, rejects stale tokens, and replays", async () => {
    const spec = makeSpec("camp_renew");
    await harness.coordinator.createCampaign(spec);
    const updated = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_renew:t1",
      facts: { price: 400 },
    });
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_renew:t1",
      expectedBlackboardVersion: updated.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    const token =
      lockRes.blackboard.lock_state.status === "LOCKED"
        ? lockRes.blackboard.lock_state.lease_token ?? ""
        : "";

    // Advance 20s and renew -> expiry moves from +45s to +65s
    harness.clock.advanceByMs(20_000);
    const r1 = await harness.coordinator.renewCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_renew:t1",
      leaseToken: token,
    });
    expect(r1.renewed).toBe(true);
    expect(r1.blackboard.lock_state.status).toBe("LOCKED");

    // Stale token rejected
    const staleRenew = await harness.coordinator.renewCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_renew:t1",
      leaseToken: "stale-token",
    });
    expect(staleRenew.renewed).toBe(false);

    // Advance in 20s heartbeats up to 140s (expiry capped at +180s)
    let latestExpiry = r1.lockExpiresAtIso;
    for (let i = 0; i < 6; i += 1) {
      harness.clock.advanceByMs(20_000);
      const r = await harness.coordinator.renewCommitLock({
        campaignId: spec.campaign_id,
        targetCallId: "camp_renew:t1",
        leaseToken: token,
      });
      expect(r.renewed).toBe(true);
      latestExpiry = r.lockExpiresAtIso;
    }

    // Advance past 180s max lifetime -> renewal rejected
    harness.clock.advanceByMs(25_000);
    const r3 = await harness.coordinator.renewCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_renew:t1",
      leaseToken: token,
    });
    expect(r3.renewed).toBe(false);

    // Replay reconstructs latest deadline
    const replayed = await harness.coordinator.replayCampaign(spec.campaign_id);
    expect(replayed.lock_state.status).toBe("LOCKED");
    if (replayed.lock_state.status === "LOCKED") {
      expect(replayed.lock_state.lock_expires_at).toBe(latestExpiry);
    }
  });

  it("releases an unconfirmed lease with updated facts, recomputes candidate, and protects booked campaigns", async () => {
    const spec = makeSpec("camp_release");
    await harness.coordinator.createCampaign(spec);
    await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t2",
      facts: { price: 450 },
    });
    const bb1 = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t1",
      facts: { price: 400 },
    });
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t1",
      expectedBlackboardVersion: bb1.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    const token =
      lockRes.blackboard.lock_state.status === "LOCKED"
        ? lockRes.blackboard.lock_state.lease_token ?? ""
        : "";

    // Stale token release rejected
    const staleRel = await harness.coordinator.releaseCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t1",
      leaseToken: "wrong-token",
      reason: "ABANDONED",
    });
    expect(staleRel.released).toBe(false);
    expect(staleRel.blackboard.lock_state.status).toBe("LOCKED");

    // Valid release with updated facts (price raised to 600 -> fails <= 500, so t2 becomes best)
    const rel = await harness.coordinator.releaseCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t1",
      leaseToken: token,
      reason: "PRICE_CHANGED",
      updatedFacts: { price: 600 },
    });
    expect(rel.released).toBe(true);
    expect(rel.blackboard.status).toBe("ACTIVE");
    expect(rel.blackboard.lock_state.status).toBe("UNLOCKED");
    expect(rel.blackboard.best_candidate?.target_call_id).toBe("camp_release:t2");

    const timers = await harness.db.query<{ timer_type: string }>(
      "SELECT timer_type FROM scheduled_timers WHERE campaign_id = $1 AND status = 'PENDING'",
      [spec.campaign_id],
    );
    expect(timers.some((t) => t.timer_type === "LOCK_EXPIRE")).toBe(false);

    // Replay reconstructs unlocked state
    const replayed = await harness.coordinator.replayCampaign(spec.campaign_id);
    expect(replayed.lock_state.status).toBe("UNLOCKED");

    // Booked campaign cannot be released
    const lock2 = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t2",
      expectedBlackboardVersion: rel.blackboard.blackboard_version,
    });
    expect(lock2.granted).toBe(true);
    const token2 =
      lock2.blackboard.lock_state.status === "LOCKED"
        ? lock2.blackboard.lock_state.lease_token ?? ""
        : "";
    const booked = await harness.coordinator.confirmCommit({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t2",
      leaseToken: token2,
    });
    expect(booked.status).toBe("BOOKED");
    const relBooked = await harness.coordinator.releaseCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_release:t2",
      leaseToken: token2,
      reason: "LATE_RELEASE",
    });
    expect(relBooked.released).toBe(false);
    expect(relBooked.blackboard.status).toBe("BOOKED");
  });
});
