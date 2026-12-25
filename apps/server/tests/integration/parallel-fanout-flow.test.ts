import { describe, expect, it, vi } from "vitest";
import type { CampaignSpec } from "@swarm-voice/contracts";
import { FakeClock } from "../../src/infra/clock.js";
import { createLogger } from "../../src/infra/logger.js";
import type { TwilioGateway } from "../../src/infra/twilio/twilio-gateway.js";
import { createCoordinatorRuntime } from "../../src/bootstrap/coordinator-runtime.js";
import { CallActor } from "../../src/modules/call-actor/call-actor.js";
import { deriveCallDirective } from "../../src/modules/coordinator/blackboard-builder.js";
import { createTestHarness } from "../harness/test-harness.js";
import { ScriptedVoiceSession } from "../harness/scripted-voice-session.js";

function makeCampaignSpec(): CampaignSpec {
  return {
    campaign_id: "camp_parallel_flow_1",
    plugin_id: "restaurant-booking",
    goal: "Book a table for 4 under $40/person",
    hard_constraints: [{ field: "price_per_person", operator: "lte", value: 40 }],
    ranking_rules: [{ field: "price_per_person", direction: "asc", weight: 1 }],
    hitl_policy: {
      ring_timeout_ms: 14_000,sms_fallback: true,
    },
    targets: [
      { id: "t1", name: "Bistro One", phone: "+15551110001" },
      { id: "t2", name: "Browser Bistro", phone: "client:browser-line-1" },
      { id: "t3", name: "Bistro Three", phone: "+15551110003" },
    ],
    max_concurrency: 3,
    fan_in_mode: "FIRST_MATCH",
    commit_authority: "AUTO_COMMIT",
  };
}

describe("Parallel fan-out integration flow (3-call race)", () => {
  it("dials 3 endpoints in parallel, syncs BEAT_OFFER, acquires CAS lock, confirms BOOKED, and winds down siblings", async () => {
    const harness = await createTestHarness();

    const dialConferenceTarget = vi.fn(async ({ to }: { to: string }) => ({
      callSid: `CA_TARGET_${to}`,
    }));
    const attachAiParticipant = vi.fn(async ({ conferenceName }: { conferenceName: string }) => ({
      callSid: `CA_AI_${conferenceName}`,
    }));

    const twilioGateway: TwilioGateway = {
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
      twilioGateway,
      publicBaseUrl: "https://example.ngrok.io",
      twilioFromNumber: "+15550001111",
    });

    const spec = makeCampaignSpec();
    const initialBb = await coordinator.createCampaign(spec);

    // 1. Parallel dialing of 3 endpoints (PSTN + client:browser-line-1 + PSTN)
    expect(dialConferenceTarget).toHaveBeenCalledTimes(3);
    expect(attachAiParticipant).toHaveBeenCalledTimes(3);
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        to: "+15551110001",
        conferenceName: "conf_camp_parallel_flow_1_t1",
      }),
    );
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        to: "client:browser-line-1",
        conferenceName: "conf_camp_parallel_flow_1_t2",
      }),
    );
    expect(dialConferenceTarget).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        to: "+15551110003",
        conferenceName: "conf_camp_parallel_flow_1_t3",
      }),
    );

    const buildActor = (targetId: string, targetName: string): CallActor =>
      new CallActor({
        campaignId: spec.campaign_id,
        targetCallId: `${spec.campaign_id}:${targetId}`,
        targetName,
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
            yield { text: "Thank you, goodbye.", done: false };
            yield { text: "", done: true };
          },
        },
        logger: createLogger("silent"),
        eventBus: harness.eventBus,
        coordinator: {
          reportFact: async (params) => ({
            blackboard: await coordinator.reportFact({
              campaignId: params.campaignId,
              targetCallId: params.targetCallId,
              facts: { [params.factKey]: params.factValue },
              confidence: params.confidence,
            }),
          }),
          requestCommitLock: (params) =>
            coordinator.requestCommitLock({
              campaignId: params.campaignId,
              targetCallId: params.targetCallId,
              expectedBlackboardVersion: params.blackboardVersion,
            }),
          confirmCommit: async (params) => {
            const blackboard = await coordinator.confirmCommit({
              campaignId: params.campaignId,
              targetCallId: params.targetCallId,
              leaseToken: params.leaseToken,
              ...(params.confirmationCode !== undefined
                ? { confirmationCode: params.confirmationCode }
                : {}),
            });
            return { confirmed: blackboard.status === "BOOKED", blackboard };
          },
          escalateToUser: async () => 'DISPATCHER_AVAILABLE',
          scheduleCallback: async (params) => {
            await coordinator.scheduleCallback({
              campaignId: params.campaignId,
              targetCallId: params.targetCallId,
              fireAtIso: params.fireAt,
              resumeAnchor: {
                turn_index: 0,
                summary: params.reason,
                captured_at: params.fireAt,
              },
              reason: params.reason,
            });
          },
          endCall: async () => undefined,
          renewCommitLock: async () => ({
            renewed: false,
            blackboard: await coordinator.getBlackboard("x"),
          }),
          releaseCommitLock: async () => ({
            released: false,
            blackboard: await coordinator.getBlackboard("x"),
          }),
          enterRemoteHold: async () => ({
            blackboard: await coordinator.getBlackboard("x"),
          }),
          resumeRemoteHold: async () => ({
            blackboard: await coordinator.getBlackboard("x"),
          }),
        },
        session: new ScriptedVoiceSession(),
      });

    const actor1 = buildActor("t1", "Bistro One");
    const actor2 = buildActor("t2", "Browser Bistro");
    const actor3 = buildActor("t3", "Bistro Three");

    // 2. Call 1 reports $36/person -> blackboard_version increments and siblings receive live BEAT_OFFER
    const bbAfterCall1 = await coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_flow_1:t1",
      facts: { price_per_person: 36 },
    });

    expect(bbAfterCall1.blackboard_version).toBe(1);
    expect(actor2.getBlackboard().blackboard_version).toBe(1);
    expect(actor3.getBlackboard().blackboard_version).toBe(1);
    expect(
      deriveCallDirective(
        actor2.getBlackboard().status,
        actor2.getBlackboard().lock_state,
        actor2.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t2",
      ),
    ).toBe("BEAT_OFFER");
    expect(
      deriveCallDirective(
        actor3.getBlackboard().status,
        actor3.getBlackboard().lock_state,
        actor3.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t3",
      ),
    ).toBe("BEAT_OFFER");

    // 3. Call 2 beats with $32/person, acquires COMMIT_LOCK, and confirms -> BOOKED
    const bbAfterCall2Fact = await coordinator.reportFact({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_flow_1:t2",
      facts: { price_per_person: 32 },
    });

    const lockResult = await coordinator.requestCommitLock({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_flow_1:t2",
      expectedBlackboardVersion: bbAfterCall2Fact.blackboard_version,
    });

    expect(lockResult.granted).toBe(true);
    if (!lockResult.granted) {
      throw new Error("Expected COMMIT_LOCK to be granted to Call 2");
    }

    // Siblings receive HOLD_OFF_PENDING_LOCK while Call 2 holds the lease
    expect(
      deriveCallDirective(
        actor1.getBlackboard().status,
        actor1.getBlackboard().lock_state,
        actor1.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t1",
      ),
    ).toBe("HOLD_OFF_PENDING_LOCK");
    expect(
      deriveCallDirective(
        actor3.getBlackboard().status,
        actor3.getBlackboard().lock_state,
        actor3.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t3",
      ),
    ).toBe("HOLD_OFF_PENDING_LOCK");

    const bookedBb = await coordinator.confirmCommit({
      campaignId: spec.campaign_id,
      targetCallId: "camp_parallel_flow_1:t2",
      leaseToken: lockResult.lease_token,
    });

    expect(bookedBb.status).toBe("BOOKED");

    // 4. Siblings receive WIND_DOWN
    expect(
      deriveCallDirective(
        actor1.getBlackboard().status,
        actor1.getBlackboard().lock_state,
        actor1.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t1",
      ),
    ).toBe("WIND_DOWN");
    expect(
      deriveCallDirective(
        actor3.getBlackboard().status,
        actor3.getBlackboard().lock_state,
        actor3.getBlackboard().best_candidate,
        "camp_parallel_flow_1:t3",
      ),
    ).toBe("WIND_DOWN");

    await harness.close();
  });
});
