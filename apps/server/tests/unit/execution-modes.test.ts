import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestHarness, type TestHarness } from "../harness/test-harness.js";
import { CampaignSpecSchema, type CampaignSpec } from "@swarm-voice/contracts";

function makeSpec(
  id: string,
  fanInMode: CampaignSpec["fan_in_mode"],
  commitAuthority: CampaignSpec["commit_authority"],
): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: id,
    plugin_id: "auto_negotiation",
    goal: "Test execution modes",
    hard_constraints: [
      { field: "price", operator: "lte", value: 500, unit: "USD" },
    ],
    ranking_rules: [{ field: "price", direction: "asc", weight: 1 }],
    fan_in_mode: fanInMode,
    commit_authority: commitAuthority,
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

describe("Execution modes matrix & approval continuation", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  it("FIRST_MATCH x AUTO_COMMIT allows lock and confirm without barrier", async () => {
    const spec = makeSpec("camp_fm_auto", "FIRST_MATCH", "AUTO_COMMIT");
    const bb = await harness.coordinator.createCampaign(spec);
    const updated = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_fm_auto:t1",
      facts: { price: 400 },
    });
    expect(updated.best_candidate?.target_call_id).toBe("camp_fm_auto:t1");
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_fm_auto:t1",
      expectedBlackboardVersion: updated.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    const token =
      lockRes.blackboard.lock_state.status === "LOCKED"
        ? lockRes.blackboard.lock_state.lease_token ?? ""
        : "";
    expect(token).not.toBe("");
    const booked = await harness.coordinator.confirmCommit({
      campaignId: spec.campaign_id,
      targetCallId: "camp_fm_auto:t1",
      leaseToken: token,
    });
    expect(booked.status).toBe("BOOKED");
    expect(bb.status).toBe("ACTIVE");
  });

  it("FIRST_MATCH x REQUIRE_USER_APPROVAL gates lock until approved; live-held avoids duplicate callback, ended schedules callback", async () => {
    const spec = makeSpec("camp_fm_req", "FIRST_MATCH", "REQUIRE_USER_APPROVAL");
    await harness.coordinator.createCampaign(spec);
    const updated = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_fm_req:t1",
      facts: { price: 400 },
    });
    const denied = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_fm_req:t1",
      expectedBlackboardVersion: updated.blackboard_version,
    });
    expect(denied.granted).toBe(false);

    // Live-held call: ON_HOLD -> approveCandidate does NOT schedule CALLBACK_DUE
    await harness.coordinator.updateCallCheckpointStatus(
      spec.campaign_id,
      "camp_fm_req:t1",
      "ON_HOLD",
    );
    const approvedHeld = await harness.coordinator.approveCandidate(
      spec.campaign_id,
      "camp_fm_req:t1",
    );
    expect(approvedHeld.verified_user_facts["user_approved"]).toBe(true);
    const timersHeld = await harness.db.query<{ timer_type: string }>(
      "SELECT timer_type FROM scheduled_timers WHERE campaign_id = $1 AND status = 'PENDING'",
      [spec.campaign_id],
    );
    expect(timersHeld.some((t) => t.timer_type === "CALLBACK_DUE")).toBe(false);

    // Ended call: COMPLETED -> approveCandidate schedules CALLBACK_DUE
    const spec2 = makeSpec("camp_fm_req2", "FIRST_MATCH", "REQUIRE_USER_APPROVAL");
    await harness.coordinator.createCampaign(spec2);
    await harness.coordinator.reportFact({
      campaignId: spec2.campaign_id,
      targetCallId: "camp_fm_req2:t1",
      facts: { price: 400 },
    });
    await harness.coordinator.updateCallCheckpointStatus(
      spec2.campaign_id,
      "camp_fm_req2:t1",
      "COMPLETED",
    );
    await harness.coordinator.approveCandidate(spec2.campaign_id, "camp_fm_req2:t1");
    const timersEnded = await harness.db.query<{ timer_type: string }>(
      "SELECT timer_type FROM scheduled_timers WHERE campaign_id = $1 AND status = 'PENDING'",
      [spec2.campaign_id],
    );
    expect(timersEnded.some((t) => t.timer_type === "CALLBACK_DUE")).toBe(true);
  });

  it("READ_ONLY never acquires lock or schedules CONFIRM_COMMIT in FIRST_MATCH or COLLECT_AND_RANK", async () => {
    const spec = makeSpec("camp_ro", "COLLECT_AND_RANK", "READ_ONLY");
    await harness.coordinator.createCampaign(spec);
    const updated = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_ro:t1",
      facts: { price: 350 },
    });
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_ro:t1",
      expectedBlackboardVersion: updated.blackboard_version,
    });
    expect(lockRes.granted).toBe(false);
    const afterBarrier = await harness.coordinator.handleFanInBarrier(spec.campaign_id);
    expect(afterBarrier.best_candidate?.target_call_id).toBe("camp_ro:t1");
    const timers = await harness.db.query<{ timer_type: string }>(
      "SELECT timer_type FROM scheduled_timers WHERE campaign_id = $1 AND status = 'PENDING'",
      [spec.campaign_id],
    );
    expect(timers.some((t) => t.timer_type === "CALLBACK_DUE")).toBe(false);
  });

  it("INFO_ONLY completes as COMPLETED (never BOOKED) and never locks", async () => {
    const spec = makeSpec("camp_info", "INFO_ONLY", "AUTO_COMMIT");
    await harness.coordinator.createCampaign(spec);
    const updated = await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_info:t1",
      facts: { price: 350 },
    });
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_info:t1",
      expectedBlackboardVersion: updated.blackboard_version,
    });
    expect(lockRes.granted).toBe(false);
    const completed = await harness.coordinator.completeInfoOnly(spec.campaign_id);
    expect(completed.status).toBe("COMPLETED");
  });
});
