import { describe, expect, it, vi } from "vitest";
import type { CampaignSpec } from "@swarm-voice/contracts";
import { FakeClock } from "../../src/infra/clock.js";
import { createLogger } from "../../src/infra/logger.js";
import type { TwilioGateway } from "../../src/infra/twilio/twilio-gateway.js";
import { CallActor } from "../../src/modules/call-actor/call-actor.js";
import { deriveCallDirective } from "../../src/modules/coordinator/blackboard-builder.js";
import { createTestHarness } from "../harness/test-harness.js";

function makeBaseSpec(overrides: Partial<CampaignSpec> = {}): CampaignSpec {
  return {
    campaign_id: "camp_parallel_1",
    plugin_id: "restaurant-booking",
    goal: "Book a table for 4 under $40/person",
    hard_constraints: [{ field: "price_per_person", operator: "lte", value: 40 }],
    ranking_rules: [{ field: "price_per_person", direction: "asc", weight: 1 }],
    hitl_policy: {
      mode: "AUTONOMOUS_WITH_ESCALATION",
      user_phone: "+15550009999",
      escalate_on_missing_facts: ["dietary"],
    },
    targets: [
      { id: "t1", name: "Bistro One", phone: "+15551110001" },
      { id: "t2", name: "WebRTC Bistro", phone: "client:bistro_two" },
      { id: "t3", name: "Bistro Three", phone: "+15551110003" },
    ],
    max_concurrency: 2,
    fan_in_mode: "FIRST_MATCH",
    commit_authority: "AUTO_COMMIT",
    ...overrides,
  };
}

describe("Parallel fan-out, EventBus blackboard sync, and lease saga", () => {
  it("dials PSTN and client:* targets identically within max_concurrency", async () => {
    const harness = await createTestHarness();
    const dialConferenceTarget = vi.fn(async () => ({ callSid: "CA_TARGET" }));
    const attachAiParticipant = vi.fn(async () => ({ callSid: "CA_AI" }));
    const mockTwilio: TwilioGateway = {
      dialConferenceTarget,
      attachAiParticipant,
      setParticipantHold: vi.fn(async () => undefined),
      bridgeUserTakeover: vi.fn(async () => ({ callSid: "CA_USER" })),
      disconnectParticipant: vi.fn(async () => undefined),
      dialUserHitl: vi.fn(async () => ({ callSid: "CA_HITL" })),
      cancelCall: vi.fn(async () => undefined),
      sendSms: vi.fn(async () => ({ messageSid: "SM_1" })),
      mintVoiceToken: vi.fn(async () => "token"),
    };

    const { SwarmCoordinator } = await import(
      "../../src/modules/coordinator/swarm-coordinator.js"
    );
    const { CampaignMailbox } = await import(
      "../../src/modules/coordinator/campaign-mailbox.js"
    );
    const { CampaignRepo } = await import(
      "../../src/infra/db/repositories/campaign.repo.js"
    );
    const { EventLogRepo } = await import(
      "../../src/infra/db/repositories/event-log.repo.js"
    );
    const { CheckpointRepo } = await import(
      "../../src/infra/db/repositories/checkpoint.repo.js"
    );
    const { TimerRepo } = await import(
      "../../src/infra/db/repositories/timer.repo.js"
    );
    const { StateReplayer } = await import(
      "../../src/modules/coordinator/state-replayer.js"
    );
    const coordinator = new SwarmCoordinator({
      db: harness.db,
      clock: harness.clock,
      logger: harness.logger,
      mailbox: new CampaignMailbox(),
      eventBus: harness.eventBus,
      campaignRepo: new CampaignRepo(harness.db.dialect),
      eventLogRepo: new EventLogRepo(harness.db.dialect),
      checkpointRepo: new CheckpointRepo(harness.db.dialect),
      timerRepo: new TimerRepo(harness.db.dialect),
      replayer: new StateReplayer(),
      lockLeaseSec: 45,
      twilioGateway: mockTwilio,
      publicBaseUrl: "https://example.ngrok.io",
      twilioFromNumber: "+15550001111",
    });

    await coordinator.createCampaign(makeBaseSpec({ max_concurrency: 2 }));

    expect(dialConferenceTarget).toHaveBeenCalledTimes(2);
    expect(attachAiParticipant).toHaveBeenCalledTimes(2);
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ to: "+15551110001", conferenceName: "camp_parallel_1:t1" }),
    );
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ to: "client:bistro_two", conferenceName: "camp_parallel_1:t2" }),
    );
  });

  it("pushes live SharedBlackboard updates to CallActor via EventBus and refuses lock under HOLD_OFF_PENDING_LOCK / WIND_DOWN", async () => {
    const harness = await createTestHarness();
    const spec = makeBaseSpec({ max_concurrency: 3 });
    const initialBb = await harness.coordinator.createCampaign(spec);

    const requestCommitLock = vi.fn(async () => ({
      granted: true as const,
      lease_token: "lease_1",
      expires_at: "2026-12-02T12:00:00.000Z",
      blackboard: initialBb,
    }));

    const actor2 = new CallActor({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_1:t2",
      targetName: "WebRTC Bistro",
      goal: spec.goal,
      hardConstraints: ["price_per_person <= 40"],
      disclosureText: "Hi, calling on behalf of a guest.",
      sttHints: [],
      initialBlackboard: initialBb,
      clock: new FakeClock(1_700_000_000_000),
      llm: {
        streamTurn: async function* () {
          yield { type: "text_delta", text: "" };
        },
      },
      logger: createLogger("silent"),
      eventBus: harness.eventBus,
      coordinator: {
        reportFact: async () => initialBb,
        requestCommitLock,
        confirmCommit: async () => initialBb,
        escalateMissingFact: async () => undefined,
        scheduleCallback: async () => initialBb,
      },
      sendFrame: () => undefined,
    });

    await harness.coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_1:t1",
      facts: { price_per_person: 36 },
    });

    expect(actor2.getBlackboard().blackboard_version).toBe(1);
    expect(
      deriveCallDirective(
        actor2.getBlackboard().status,
        actor2.getBlackboard().lock_state,
        actor2.getBlackboard().best_candidate,
        "camp_parallel_1:t2",
      ),
    ).toBe("BEAT_OFFER");

    await harness.coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_1:t1",
      expectedBlackboardVersion: 1,
    });

    expect(
      deriveCallDirective(
        actor2.getBlackboard().status,
        actor2.getBlackboard().lock_state,
        actor2.getBlackboard().best_candidate,
        "camp_parallel_1:t2",
      ),
    ).toBe("HOLD_OFF_PENDING_LOCK");

    const refused = await actor2.executeTools([
      {
        tool: "request_commit_lock",
        blackboard_version: 2,
        summary: "Table for 4 at $36",
      },
    ]);
    expect(refused[0]?.ok).toBe(false);
    expect(requestCommitLock).not.toHaveBeenCalled();

    actor2.close();
  });

  it("handles COLLECT_AND_RANK barrier, INFO_ONLY completion, and COMMIT_LEASE_EXPIRE runner-up promotion", async () => {
    const harness = await createTestHarness();
    const rankSpec = makeBaseSpec({
      campaign_id: "camp_rank",
      fan_in_mode: "COLLECT_AND_RANK",
      fan_in_barrier_sec: 30,
    });
    await harness.coordinator.createCampaign(rankSpec);
    await harness.coordinator.reportFact({
      campaignId: "camp_rank",
      targetCallId: "camp_rank:t1",
      facts: { price_per_person: 38 },
    });
    await harness.coordinator.reportFact({
      campaignId: "camp_rank",
      targetCallId: "camp_rank:t2",
      facts: { price_per_person: 32 },
    });

    const rankedBb = await harness.coordinator.handleFanInBarrier("camp_rank");
    expect(rankedBb.best_candidate?.target_call_id).toBe("camp_rank:t2");

    const infoSpec = makeBaseSpec({
      campaign_id: "camp_info",
      fan_in_mode: "INFO_ONLY",
    });
    await harness.coordinator.createCampaign(infoSpec);
    const infoBb = await harness.coordinator.completeInfoOnly("camp_info");
    expect(infoBb.status).toBe("BOOKED");

    const leaseSpec = makeBaseSpec({
      campaign_id: "camp_lease",
      fan_in_mode: "FIRST_MATCH",
    commit_authority: "AUTO_COMMIT",
    });
    await harness.coordinator.createCampaign(leaseSpec);
    await harness.coordinator.reportFact({
      campaignId: "camp_lease",
      targetCallId: "camp_lease:t1",
      facts: { price_per_person: 35 },
    });
    await harness.coordinator.reportFact({
      campaignId: "camp_lease",
      targetCallId: "camp_lease:t2",
      facts: { price_per_person: 39 },
    });
    const lockRes = await harness.coordinator.requestCommitLock({
      campaignId: "camp_lease",
      targetCallId: "camp_lease:t1",
      expectedBlackboardVersion: 1,
    });
    expect(lockRes.granted).toBe(true);
    if (!lockRes.granted) {
      throw new Error("Expected lock to be granted");
    }

    harness.clock.advanceByMs(46_000);
    const expiredBb = await harness.coordinator.expireCommitLease(
      "camp_lease",
      "camp_lease:t1",
      lockRes.lease_token,
    );
    expect(expiredBb.status).toBe("ACTIVE");
    expect(expiredBb.lock_state.status).toBe("UNLOCKED");
    expect(expiredBb.best_candidate?.target_call_id).toBe("camp_lease:t2");
  });
});
