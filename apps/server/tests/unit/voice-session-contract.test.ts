import { describe, expect, it } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import { CallActor } from '../../src/modules/call-actor/call-actor.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';
import { ScriptedVoiceSession } from '../harness/scripted-voice-session.js';

function makeBlackboard(): SharedBlackboard {
  return {
    campaign_id: 'camp-port',
    status: 'ACTIVE',
    blackboard_version: 1,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

function makeLlm(chunks: readonly string[]): LlmGateway {
  return {
    async generateStructuredJson() {
      throw new Error('Not used in the voice session contract test');
    },
    async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
      for (const text of chunks) {
        if (request.signal?.aborted) { return; }
        yield { text, done: false };
      }
    },
  };
}

function makeCoordinator(outcome: 'DISPATCHER_AVAILABLE' | 'DISPATCHER_BUSY'): CoordinatorPort {
  return {
    async reportFact() { return { blackboard: makeBlackboard() }; },
    async requestCommitLock() { return { granted: false, blackboard: makeBlackboard() }; },
    async confirmCommit() { return { confirmed: false, blackboard: makeBlackboard() }; },
    async renewCommitLock() { return { renewed: false, blackboard: makeBlackboard() }; },
    async releaseCommitLock() { return { released: false, blackboard: makeBlackboard() }; },
    async enterRemoteHold() { return { blackboard: makeBlackboard() }; },
    async resumeRemoteHold() { return { blackboard: makeBlackboard() }; },
    async escalateToUser() { return outcome; },
    async holdForTransfer() {},
    async scheduleCallback() {},
    async endCall() {},
  };
}

function makeActor(
  session: ScriptedVoiceSession,
  clock: FakeClock,
  options: { readonly chunks?: readonly string[]; readonly freight?: boolean } = {},
): CallActor {
  return new CallActor({
    campaignId: 'camp-port',
    targetCallId: 'camp-port:t1',
    targetName: 'Acme Auto',
    goal: 'Book an oil change',
    hardConstraints: [],
    disclosureText: 'Hi, I am an AI assistant.',
    sttHints: [],
    initialBlackboard: makeBlackboard(),
    clock,
    llm: makeLlm(options.chunks ?? []),
    logger: createLogger('silent'),
    coordinator: makeCoordinator('DISPATCHER_BUSY'),
    session,
    silenceTimeoutMs: 5000,
    ...(options.freight === true ? { enableFreightExceptionGate: true } : {}),
  });
}

describe('VoiceSession contract', () => {
  it('streams utterance text and truncates the assistant turn on interrupt', async () => {
    const session = new ScriptedVoiceSession();
    const actor = makeActor(session, new FakeClock(), { chunks: ['We can ', 'offer Tuesday.'] });
    session.emitSetup({ sessionId: 'sess-1', connectionType: 'reconnect' });

    await session.emitUtterance('What times do you have?');

    expect(session.frames).toEqual([
      {
        type: 'text',
        token: 'We can ',
        last: false,
        interruptible: true,
        preemptible: true,
      },
      {
        type: 'text',
        token: 'offer Tuesday.',
        last: false,
        interruptible: true,
        preemptible: true,
      },
      { type: 'text', token: '', last: true, interruptible: true, preemptible: true },
    ]);

    session.emitInterrupt('We can offer');
    const turns = actor.getTurns();
    expect(turns[turns.length - 1]).toEqual({
      role: 'assistant',
      content: 'We can offer',
    });
    actor.close();
  });

  it('routes speaker activity and DTMF through the watchdog', async () => {
    const session = new ScriptedVoiceSession();
    const clock = new FakeClock();
    const actor = makeActor(session, clock);
    session.emitSetup({ sessionId: 'sess-1', connectionType: 'reconnect' });

    session.emitSpeakerEvent({ event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    actor.tickTimers();
    expect(session.frames).toEqual([
      {
        type: 'text',
        token: 'Are you still there?',
        last: true,
        interruptible: true,
        preemptible: true,
      },
    ]);

    session.emitDtmf('1');
    clock.advanceByMs(5000);
    actor.tickTimers();
    expect(session.frames).toHaveLength(1);

    session.emitSpeakerEvent({ event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    actor.tickTimers();
    session.emitSpeakerEvent({ event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    actor.tickTimers();
    expect(session.frames[session.frames.length - 1]).toEqual({ type: 'end' });
    actor.close();
  });

  it('routes tokens-played to the freight flow and stops on session close', async () => {
    const session = new ScriptedVoiceSession();
    const clock = new FakeClock();
    const actor = makeActor(session, clock, { freight: true });
    session.emitSetup({ sessionId: 'sess-1', connectionType: 'reconnect' });

    await session.emitUtterance('I have a breakdown');
    session.emitTokensPlayed();
    expect(session.frames).toContainEqual({
      type: 'text',
      token: 'The dispatcher is on another line and will join when free. Please hold.',
      last: true,
      interruptible: false,
      preemptible: false,
    });
    expect(session.frames.some((f) => f.type === 'end')).toBe(false);

    const frameCount = session.frames.length;
    session.emitSpeakerEvent({ event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    session.emitClose({ reason: 'socket_closed' });
    actor.tickTimers();
    expect(session.frames).toHaveLength(frameCount);
  });
});
