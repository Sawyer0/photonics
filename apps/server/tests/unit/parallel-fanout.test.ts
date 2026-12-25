import { describe, expect, it, vi } from "vitest";
import type { CampaignSpec } from "@swarm-voice/contracts";
import { FakeClock } from "../../src/infra/clock.js";
import { createLogger } from "../../src/infra/logger.js";
import type { TwilioGateway } from "../../src/infra/twilio/twilio-gateway.js";
import { createCoordinatorRuntime } from "../../src/bootstrap/coordinator-runtime.js";
import { CallActor } from "../../src/modules/call-actor/call-actor.js";
import { deriveCallDirective } from "../../src/modules/coordinator/blackboard-builder.js";
import { ScriptedVoiceSession } from "../harness/scripted-voice-session.js";
import { createTestHarness } from "../harness/test-harness.js";

function makeBaseSpec(overrides: Partial<CampaignSpec> = {}): CampaignSpec {
  return {
    campaign_id: "camp_parallel_1",
    plugin_id: "restaurant-booking",
    goal: "Book a table for 4 under $40/person",
    hard_constraints: [{ field: "price_per_person", operator: "lte", value: 40 }],
    ranking_rules: [{ field: "price_per_person", direction: "asc", weight: 1 }],
    hitl_policy: {
      ring_timeout_ms: 14_000,sms_fallback: true,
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
    setParticipantMuted: vi.fn(async () => undefined),
    completeConference: vi.fn(async () => undefined),
      bridgeUserTakeover: vi.fn(async () => ({ callSid: "CA_USER" })),
      disconnectParticipant: vi.fn(async () => undefined),
      dialUserHitl: vi.fn(async () => ({ callSid: "CA_HITL" })),
      cancelCall: vi.fn(async () => undefined),
      redirectCall: vi.fn(async () => undefined),
      listConferenceParticipants: vi.fn(async () => []),
      sendSms: vi.fn(async () => ({ messageSid: "SM_1" })),
      mintVoiceToken: vi.fn(async () => "token"),
    };

    const { coordinator } = createCoordinatorRuntime({
      db: harness.db,
      clock: harness.clock,
      logger: harness.logger,
      eventBus: harness.eventBus,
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
      expect.objectContaining({ to: "+15551110001", conferenceName: "conf_camp_parallel_1_t1" }),
    );
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        to: "client:bistro_two",
        conferenceName: "conf_camp_parallel_1_t2",
      }),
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
        generateStructuredJson: async () => {
          throw new Error("Unexpected generateStructuredJson call");
        },
        streamChat: async function* () {
          yield { text: "", done: true };
        },
      },
      logger: createLogger("silent"),
      eventBus: harness.eventBus,
      coordinator: {
        reportFact: async () => ({ blackboard: initialBb }),
        requestCommitLock,
        confirmCommit: async () => ({ confirmed: true, blackboard: initialBb }),
        escalateToUser: async () => 'DISPATCHER_AVAILABLE',
        scheduleCallback: async () => undefined,
        endCall: async () => undefined,
        renewCommitLock: async () => ({ renewed: false, blackboard: initialBb }),
        releaseCommitLock: async () => ({ released: false, blackboard: initialBb }),
        enterRemoteHold: async () => ({ blackboard: initialBb }),
        resumeRemoteHold: async () => ({ blackboard: initialBb }),
      },
      session: new ScriptedVoiceSession(),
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
    expect(infoBb.status).toBe("COMPLETED");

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
