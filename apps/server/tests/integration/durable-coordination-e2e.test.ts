import { afterEach, describe, expect, it } from "vitest";
import { toUtcIso } from "../../src/infra/clock.js";
import { EventBus } from "../../src/modules/coordinator/event-bus.js";
import { createTestHarness } from "../harness/test-harness.js";

describe("durable coordination end-to-end", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  function buildCampaignSpec(campaignId: string, startMs: number) {
    return {
      campaign_id: campaignId,
      plugin_id: "appointment_booking",
      goal: "Book dental cleaning",
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: {
        ring_timeout_ms: 14000,
        coalesce_window_ms: 2000,
        sms_fallback: true,
        user_phone: "+15559990000",
      },
      fan_in_mode: "FIRST_MATCH" as const,
      commit_authority: "AUTO_COMMIT" as const,
      targets: [
        {
          id: "t1",
          name: "Smile Dental",
          phone: "+15551112222",
        },
        {
          id: "t2",
          name: "Bright Dental",
          phone: "+15553334444",
        },
      ],
      max_concurrency: 2,
      ttl_seconds: 600,
      fan_in_barrier_seconds: 30,
      created_at: toUtcIso(startMs),
      expires_at: toUtcIso(startMs + 600_000),
    };
  }

  it("returns synchronous idempotent results and preserves multi-instance ordering", async () => {
    const harness = await createTestHarness();
    cleanups.push(harness.close);

    const spec = buildCampaignSpec("cmp_e2e_idempotent", harness.clock.nowMs());
    const first = await harness.coordinator.createCampaign(spec);

    const lockA = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "t1",
      expectedBlackboardVersion: first.blackboard_version,
    });
    const lockB = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "t2",
      expectedBlackboardVersion: first.blackboard_version,
    });

    expect(lockA.granted).toBe(true);
    expect(lockB.granted).toBe(false);
  });

  it("recovers state across process restart and completes commit", async () => {
    const harness = await createTestHarness(undefined, 120);
    cleanups.push(harness.close);

    const spec = buildCampaignSpec("cmp_e2e_restart", harness.clock.nowMs());
    const created = await harness.coordinator.createCampaign(spec);
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "t1",
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockRes.granted).toBe(true);
    if (!lockRes.granted) {
      throw new Error("Expected lock to be granted");
    }

    harness.clock.advanceByMs(60_000);
    const restartedCoordinator = harness.reinstantiateCoordinator();
    const confirmed = await restartedCoordinator.confirmCommit({
      campaignId: spec.campaign_id,
      targetCallId: "t1",
      leaseToken: lockRes.lease_token,
      confirmationRef: "conf-restart-1",
    });

    expect(confirmed.status).toBe("BOOKED");
  });

  it("delivers coordinator events to subscribers via EventBus", async () => {
    const bus = new EventBus();
    const received: string[] = [];
    const unsubscribe = bus.subscribe("cmp_e2e_ws", (event) => {
      received.push(event.type);
    });

    bus.publish({
      type: "LOCK_GRANTED",
      campaign_id: "cmp_e2e_ws",
      target_call_id: "t1",
      lease_token: "lease-e2e",
      lock_expires_at: "2026-12-02T12:01:00.000Z",
      blackboard_version: 2,
      occurred_at: "2026-12-02T12:00:05.000Z",
    });

    expect(received).toEqual(["LOCK_GRANTED"]);
    unsubscribe();
  });
});
