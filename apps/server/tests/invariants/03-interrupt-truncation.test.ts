import { describe, expect, it } from "vitest";
import type { SharedBlackboard } from "@swarm-voice/contracts";
import { FakeClock } from "../../src/infra/clock.js";
import { createLogger } from "../../src/infra/logger.js";
import { CallActor } from "../../src/modules/call-actor/call-actor.js";
import {
  RelayOutgoingFrameSchema,
  type RelayOutgoingFrame,
} from "../../src/modules/call-actor/relay-protocol.js";
import type { CoordinatorPort } from "../../src/modules/call-actor/tool-executor.js";
import { MockLlmGateway } from "../harness/mock-llm-gateway.js";

describe("Invariant 03: Interrupt Truncation", () => {
  it("aborts in-flight LLM stream, stops text frames, and truncates local assistant turn to utteranceUntilInterrupt", async () => {
    const clock = new FakeClock("2026-12-02T12:00:00.000Z");
    const llm = new MockLlmGateway();
    llm.enqueueStreamChunks(["We have ", "an opening ", "at 2 PM ", "tomorrow afternoon."]);

    const initialBlackboard: SharedBlackboard = {
      campaign_id: "camp-inv-03",
      status: "ACTIVE",
      blackboard_version: 1,
      directive: "CONTINUE",
      active_call_count: 1,
      verified_user_facts: {},
      best_candidate: null,
      lock_state: { status: "UNLOCKED" },
      updated_at: "2026-12-02T12:00:00.000Z",
    };

    const coordinator: CoordinatorPort = {
      reportFact: async () => ({ blackboard: initialBlackboard }),
      requestCommitLock: async () => ({ granted: false, blackboard: initialBlackboard }),
      confirmCommit: async () => ({ confirmed: false, blackboard: initialBlackboard }),
      scheduleCallback: async () => {},
      escalateToUser: async () => 'DIALING',
      endCall: async () => {},
      renewCommitLock: async () => ({ renewed: false, blackboard: initialBlackboard }),
      releaseCommitLock: async () => ({ released: false, blackboard: initialBlackboard }),
      enterRemoteHold: async () => ({ blackboard: initialBlackboard }),
      resumeRemoteHold: async () => ({ blackboard: initialBlackboard }),
    };

    const outboundFrames: RelayOutgoingFrame[] = [];
    const actor = new CallActor({
      campaignId: "camp-inv-03",
      targetCallId: "call-inv-03",
      targetName: "Downtown Dental",
      goal: "Book a dental cleaning",
      hardConstraints: ["Must be after 1 PM"],
      sttHints: [],
      disclosureText: "Hi, I am calling on behalf of a patient.",
      clock,
      llm,
      logger: createLogger("silent"),
      coordinator,
      initialBlackboard,
      sendFrame: (payload) => {
        outboundFrames.push(RelayOutgoingFrameSchema.parse(JSON.parse(payload)));
      },
    });

    await actor.handleFrame({
      type: "setup",
      sessionId: "VX_INV_03",
      callSid: "CA_INV_03",
      from: "+15550001111",
      to: "+15550002222",
    });

    actor.onAmdHumanDetected();

    // Clear initial hints & disclosure frames
    outboundFrames.length = 0;

    // Trigger streaming LLM turn
    const promptPromise = actor.handleFrame({
      type: "prompt",
      voicePrompt: "What times do you have available?",
      last: true,
    });

    // Yield microtasks so the first chunk is emitted while the stream is still in-flight
    await Promise.resolve();
    await Promise.resolve();

    const textFramesBeforeInterrupt = outboundFrames.filter(
      (f): f is Extract<RelayOutgoingFrame, { type: "text" }> => f.type === "text",
    );
    expect(textFramesBeforeInterrupt.length).toBeGreaterThanOrEqual(1);
    for (const frame of textFramesBeforeInterrupt) {
      expect(frame.interruptible).toBe(true);
      expect(frame.preemptible).toBe(true);
    }

    // Send interrupt mid-stream
    const utteranceUntilInterrupt = "We have an";
    await actor.handleFrame({
      type: "interrupt",
      utteranceUntilInterrupt,
    });

    await promptPromise;

    // 1. In-flight LLM stream AbortSignal must be aborted
    expect(llm.lastStreamSignal?.aborted).toBe(true);

    // 2. No further text frames emitted after interrupt
    const textFramesAfterInterrupt = outboundFrames.filter(
      (f): f is Extract<RelayOutgoingFrame, { type: "text" }> => f.type === "text",
    );
    expect(textFramesAfterInterrupt.length).toBeLessThan(4);

    // 3. Local working memory assistant turn is strictly truncated to utteranceUntilInterrupt
    const turns = actor.getTurns();
    const lastTurn = turns[turns.length - 1];
    expect(lastTurn).toEqual({
      role: "assistant",
      content: utteranceUntilInterrupt,
    });
  });
});
