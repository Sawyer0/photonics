import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import { ActorRegistry } from '../../src/modules/call-actor/actor-registry.js';
import { CallActor, DISCLOSURE_SETTLE_MS } from '../../src/modules/call-actor/call-actor.js';
import { classifyOpener } from '../../src/modules/call-actor/opener-classifier.js';
import { assemblePrompt, MAX_LOCAL_TURNS } from '../../src/modules/call-actor/prompt-assembler.js';
import {
  isKnownRelayErrorCode,
  serializeOutgoingRelayFrame,
} from '../../src/modules/call-actor/relay-protocol.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';

function makeBlackboard(version = 1): SharedBlackboard {
  return {
    campaign_id: 'camp-1',
    status: 'ACTIVE',
    blackboard_version: version,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 2,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

function makeMockLlm(chunks: readonly string[]): LlmGateway {
  return {
    async generateStructuredJson() {
      throw new Error('Not used in CallActor unit test');
    },
    async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
      for (let i = 0; i < chunks.length; i += 1) {
        if (request.signal?.aborted) {
          return;
        }
        const text = chunks[i] ?? '';
        yield { text, done: i === chunks.length - 1 };
      }
    },
  };
}

function makeMockCoordinator(initialVersion = 1): CoordinatorPort {
  let version = initialVersion;
  return {
    async reportFact() {
      version += 1;
      return { blackboard: makeBlackboard(version) };
    },
    async requestCommitLock(input) {
      return {
        granted: input.blackboardVersion === version,
        blackboard: makeBlackboard(version),
      };
    },
    async confirmCommit() {
      return { confirmed: true, blackboard: makeBlackboard(version) };
    },
    async escalateToUser() {
      return 'DIALING';
    },
    async scheduleCallback() {},
    async endCall() {},
    async renewCommitLock() {
      return { renewed: false, blackboard: makeBlackboard(version) };
    },
    async releaseCommitLock() {
      return { released: false, blackboard: makeBlackboard(version) };
    },
    async enterRemoteHold() {
      return { blackboard: makeBlackboard(version) };
    },
    async resumeRemoteHold() {
      return { blackboard: makeBlackboard(version) };
    },
  };
}

describe('CallActor & ConversationRelay protocol', () => {
  it('enforces boolean interruptible/preemptible and recognizes known error codes', () => {
    const serialized = serializeOutgoingRelayFrame({
      type: 'text',
      token: 'Hello',
      last: true,
      interruptible: true,
      preemptible: true,
    });
    expect(JSON.parse(serialized)).toEqual({
      type: 'text',
      token: 'Hello',
      last: true,
      interruptible: true,
      preemptible: true,
    });

    expect(() =>
      serializeOutgoingRelayFrame({
        type: 'text',
        token: 'Bad',
        last: true,
        // @ts-expect-error testing runtime rejection of string interruptible
        interruptible: 'any',
        preemptible: true,
      }),
    ).toThrow();

    expect(isKnownRelayErrorCode(64101)).toBe(true);
    expect(isKnownRelayErrorCode(64105)).toBe(true);
    expect(isKnownRelayErrorCode(64106)).toBe(true);
    expect(isKnownRelayErrorCode(64107)).toBe(true);
    expect(isKnownRelayErrorCode(99999)).toBe(false);
  });

  it('assembles 3-zone prompt with k=8 turn cap, summary, TTS rules, and compact blackboard', () => {
    const turns = Array.from({ length: 12 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Turn ${idx + 1}`,
    }));

    const assembled = assemblePrompt({
      goal: 'Book an oil change',
      targetName: 'Acme Auto',
      targetCallId: 'call-1',
      hardConstraints: ['Max price 120 dollars'],
      turns,
      rollingSummary: 'Caller confirmed Tuesday availability. Pricing is under review.',
      blackboard: makeBlackboard(3),
    });

    expect(assembled.zone2Turns).toHaveLength(MAX_LOCAL_TURNS);
    expect(assembled.zone2Turns[0]?.content).toBe('Turn 5');
    expect(assembled.zone1System).toContain('NEVER use raw markdown');
    expect(assembled.zone1System).toContain('V I N');
    expect(assembled.zone3BlackboardJson.length).toBeLessThan(200);
  });

  it('classifies early-turn openers accurately', () => {
    expect(classifyOpener('Press 1 for service, press 2 for parts')).toBe('IVR');
    expect(classifyOpener('Please leave a message after the beep')).toBe('VOICEMAIL');
    expect(classifyOpener('Front desk, how may I direct your call?')).toBe('GATEKEEPER');
    expect(classifyOpener('Sorry, you have the wrong number')).toBe('WRONG_NUMBER');
    expect(classifyOpener('Hi, this is Mike in service, how can I help?')).toBe('DECISION_MAKER');
  });

  it('emits hints after setup, delays disclosure, streams preemptible text, and truncates on interrupt', async () => {
    const clock = new FakeClock();
    const sent: Array<Record<string, unknown>> = [];
    const actor = new CallActor({
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      targetName: 'Acme Auto',
      goal: 'Book an oil change',
      hardConstraints: [],
      disclosureText: 'Hi, I am an AI assistant calling on behalf of Alex.',
      sttHints: ['Acme Auto', 'synthetic oil'],
      initialBlackboard: makeBlackboard(1),
      clock,
      llm: makeMockLlm(['We can ', 'offer Tuesday ', 'at 2 PM.']),
      logger: createLogger('silent'),
      coordinator: makeMockCoordinator(1),
      sendFrame: (raw) => {
        sent.push(z.record(z.string(), z.unknown()).parse(JSON.parse(raw)));
      },
    });

    await actor.handleFrame({
      type: 'setup',
      sessionId: 'sess-1',
      callSid: 'CA123',
      customParameters: { targetCallId: 'call-1', campaignId: 'camp-1' },
    });

    expect(sent[0]).toEqual({ type: 'hints', hints: 'Acme Auto,synthetic oil' });
    expect(sent).toHaveLength(1);

    clock.advanceByMs(DISCLOSURE_SETTLE_MS);
    actor.tickTimers();
    expect(sent[1]).toEqual({
      type: 'text',
      token: 'Hi, I am an AI assistant calling on behalf of Alex.',
      last: true,
      interruptible: false,
      preemptible: false,
    });

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'Sure, what time works?' });
    expect(sent[2]).toEqual({
      type: 'text',
      token: 'We can ',
      last: false,
      interruptible: true,
      preemptible: true,
    });

    await actor.handleFrame({
      type: 'interrupt',
      utteranceUntilInterrupt: 'We can offer',
    });
    const turns = actor.getTurns();
    expect(turns[turns.length - 1]).toEqual({
      role: 'assistant',
      content: 'We can offer',
    });
  });

  it('arms SilenceWatchdog on speaker-events end and closes on second timeout', async () => {
    const clock = new FakeClock();
    const sent: Array<Record<string, unknown>> = [];
    const actor = new CallActor({
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      targetName: 'Acme Auto',
      goal: 'Book an oil change',
      hardConstraints: [],
      disclosureText: 'Disclosure',
      sttHints: [],
      initialBlackboard: makeBlackboard(1),
      clock,
      llm: makeMockLlm(['Okay.']),
      logger: createLogger('silent'),
      coordinator: makeMockCoordinator(1),
      sendFrame: (raw) => {
        sent.push(z.record(z.string(), z.unknown()).parse(JSON.parse(raw)));
      },
      silenceTimeoutMs: 5000,
    });

    await actor.handleFrame({
      type: 'setup',
      sessionId: 'sess-1',
      callSid: 'CA123',
      connectionType: 'reconnect',
    });

    await actor.handleFrame({ type: 'speaker-events', event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    actor.tickTimers();
    expect(sent[0]).toEqual({
      type: 'text',
      token: 'Are you still there?',
      last: true,
      interruptible: true,
      preemptible: true,
    });

    await actor.handleFrame({ type: 'speaker-events', event: 'agentSpeechEnd' });
    clock.advanceByMs(5000);
    actor.tickTimers();
    expect(sent[1]).toEqual({ type: 'end' });
  });

  it('chains report_fact before request_commit_lock in same turn without stale version', async () => {
    const clock = new FakeClock();
    const registry = new ActorRegistry();
    const actor = new CallActor({
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      targetName: 'Acme Auto',
      goal: 'Book an oil change',
      hardConstraints: [],
      disclosureText: 'Disclosure',
      sttHints: [],
      initialBlackboard: makeBlackboard(1),
      clock,
      llm: makeMockLlm([]),
      logger: createLogger('silent'),
      coordinator: makeMockCoordinator(1),
      sendFrame: () => {},
    });
    registry.register('call-1', actor);

    const results = await actor.executeTools([
      { tool: 'report_fact', fact_key: 'price_cents', fact_value: 8500, confidence: 0.95 },
      { tool: 'request_commit_lock', blackboard_version: 1, summary: 'Locking 8500' },
    ]);

    expect(results[0]?.ok).toBe(true);
    expect(results[1]?.ok).toBe(true);
    expect(results[1]?.detail).toBe('lock_granted');
    expect(actor.getBlackboard().blackboard_version).toBe(2);
  });
});
