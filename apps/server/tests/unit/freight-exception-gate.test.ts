import { describe, expect, it } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import {
  CallActor,
  EXCEPTION_TTS_SAFETY_MS,
} from '../../src/modules/call-actor/call-actor.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';
import { ScriptedVoiceSession } from '../harness/scripted-voice-session.js';

function makeBlackboard(): SharedBlackboard {
  return {
    campaign_id: 'camp-1',
    status: 'ACTIVE',
    blackboard_version: 1,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: '2026-12-10T12:00:00.000Z',
  };
}

interface Counters {
  llmCalls: number;
  escalations: number;
  reportedKeys: string[];
  transferHolds: number;
}

function makeCounters(): Counters {
  return { llmCalls: 0, escalations: 0, reportedKeys: [], transferHolds: 0 };
}

function makeCoordinator(
  counters: Counters,
  outcome: 'DISPATCHER_AVAILABLE' | 'DISPATCHER_BUSY',
): CoordinatorPort {
  return {
    async reportFact(input) {
      counters.reportedKeys.push(input.factKey);
      return { blackboard: makeBlackboard() };
    },
    async requestCommitLock() {
      return { granted: false, blackboard: makeBlackboard() };
    },
    async confirmCommit() {
      return { confirmed: false, blackboard: makeBlackboard() };
    },
    async renewCommitLock() {
      return { renewed: false, blackboard: makeBlackboard() };
    },
    async releaseCommitLock() {
      return { released: false, blackboard: makeBlackboard() };
    },
    async enterRemoteHold() {
      return { blackboard: makeBlackboard() };
    },
    async resumeRemoteHold() {
      return { blackboard: makeBlackboard() };
    },
    async escalateToUser() {
      counters.escalations += 1;
      return outcome;
    },
    async holdForTransfer() {
      counters.transferHolds += 1;
    },
    async scheduleCallback() {},
    async endCall() {},
  };
}

function makeCountingLlm(counters: Counters): LlmGateway {
  return {
    async generateStructuredJson() {
      throw new Error('not used');
    },
    async *streamChat(_request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
      counters.llmCalls += 1;
      yield { text: 'LLM response', done: true };
    },
  };
}

async function buildActor(
  counters: Counters,
  outcome: 'DISPATCHER_AVAILABLE' | 'DISPATCHER_BUSY' = 'DISPATCHER_BUSY',
) {
  const clock = new FakeClock();
  const session = new ScriptedVoiceSession();
  const actor = new CallActor({
    campaignId: 'camp-1',
    targetCallId: 'call-1',
    targetName: 'Driver Mike',
    goal: 'Check in on Load 1042',
    hardConstraints: [],
    disclosureText: 'Disclosure',
    sttHints: [],
    initialBlackboard: makeBlackboard(),
    clock,
    llm: makeCountingLlm(counters),
    logger: createLogger('silent'),
    coordinator: makeCoordinator(counters, outcome),
    session,
    enableFreightExceptionGate: true,
  });
  session.emitSetup({ sessionId: 'sess-1', connectionType: 'reconnect' });
  return { actor, clock, session };
}

describe('CallActor freight exception gate', () => {
  it('bypasses the LLM and escalates once on a RED exception', async () => {
    const counters = makeCounters();
    const { session } = await buildActor(counters, 'DISPATCHER_AVAILABLE');

    await session.emitUtterance('I have a breakdown');
    session.emitTokensPlayed();

    expect(counters.llmCalls).toBe(0);
    expect(counters.escalations).toBe(1);
    expect(counters.reportedKeys).toEqual(['load_status', 'escalation_reason']);
    expect(counters.transferHolds).toBe(1);
    expect(session.frames).toContainEqual({
      type: 'text',
      token: 'A dispatcher is joining now. Please hold.',
      last: true,
      interruptible: false,
      preemptible: false,
    });
  });

  it('holds the line after tokens-played when dispatcher is busy', async () => {
    const counters = makeCounters();
    const { session } = await buildActor(counters, 'DISPATCHER_BUSY');

    await session.emitUtterance('I have a breakdown');
    session.emitTokensPlayed();

    expect(session.frames[session.frames.length - 1]).toEqual({
      type: 'text',
      token: 'The dispatcher is on another line and will join when free. Please hold.',
      last: true,
      interruptible: false,
      preemptible: false,
    });
    expect(counters.transferHolds).toBe(1);
    expect(session.frames.some((f) => f.type === 'end')).toBe(false);
  });

  it('holds the line via the safety timer when tokens-played never arrives', async () => {
    const counters = makeCounters();
    const { actor, clock, session } = await buildActor(counters, 'DISPATCHER_BUSY');

    await session.emitUtterance('I have a breakdown');
    expect(session.frames.some((f) => f.type === 'end')).toBe(false);

    clock.advanceByMs(EXCEPTION_TTS_SAFETY_MS);
    actor.tickTimers();
    await Promise.resolve();

    expect(counters.transferHolds).toBe(1);
    expect(session.frames.some((f) => f.type === 'end')).toBe(false);
  });
});
