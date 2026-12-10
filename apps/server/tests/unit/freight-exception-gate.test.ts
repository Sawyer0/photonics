import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CallActorToolCallSchema,
  type SharedBlackboard,
} from '@swarm-voice/contracts';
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
  outcome: 'DIALING' | 'BUSY_SMS_FALLBACK',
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
  outcome: 'DIALING' | 'BUSY_SMS_FALLBACK' = 'BUSY_SMS_FALLBACK',
) {
  const clock = new FakeClock();
  const sent: Array<Record<string, unknown>> = [];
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
    sendFrame: (raw) => {
      sent.push(z.record(z.string(), z.unknown()).parse(JSON.parse(raw)));
    },
    enableFreightExceptionGate: true,
  });
  await actor.handleFrame({
    type: 'setup',
    sessionId: 'sess-1',
    callSid: 'CA123',
    connectionType: 'reconnect',
  });
  return { actor, clock, sent };
}

describe('CallActor freight exception gate', () => {
  it('bypasses the LLM and escalates once on a RED exception', async () => {
    const counters = makeCounters();
    const { actor, sent } = await buildActor(counters);

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I blew a tire' });

    expect(counters.llmCalls).toBe(0);
    expect(counters.escalations).toBe(1);
    expect(counters.reportedKeys).toEqual(['load_status', 'escalation_reason']);
    expect(sent).toContainEqual({
      type: 'text',
      token:
        'Our dispatcher is on another line. I sent them a message and they will ' +
        'call you back shortly. Goodbye.',
      last: true,
      interruptible: false,
      preemptible: false,
    });
  });

  it('latches so rapid prompts cannot double-fire', async () => {
    const counters = makeCounters();
    const { actor } = await buildActor(counters);

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'The rate changed' });
    await actor.handleFrame({ type: 'prompt', voicePrompt: 'Also detention' });

    expect(counters.escalations).toBe(1);
    expect(counters.llmCalls).toBe(0);
  });

  it('ends the call after tokens-played on a busy fallback', async () => {
    const counters = makeCounters();
    const { actor, sent } = await buildActor(counters, 'BUSY_SMS_FALLBACK');

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I have a breakdown' });
    await actor.handleFrame({ type: 'info', name: 'tokens-played' });

    expect(sent[sent.length - 1]).toEqual({ type: 'end' });
  });

  it('ends the call via the safety timer when tokens-played never arrives', async () => {
    const counters = makeCounters();
    const { actor, clock, sent } = await buildActor(counters, 'BUSY_SMS_FALLBACK');

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I have a breakdown' });
    clock.advanceByMs(EXCEPTION_TTS_SAFETY_MS);
    actor.tickTimers();

    expect(sent[sent.length - 1]).toEqual({ type: 'end' });
  });

  it('holds the driver only after the transfer line finishes on DIALING', async () => {
    const counters = makeCounters();
    const { actor } = await buildActor(counters, 'DIALING');

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I have a breakdown' });
    expect(counters.transferHolds).toBe(0);

    await actor.handleFrame({ type: 'info', name: 'tokens-played' });
    await Promise.resolve();
    await Promise.resolve();

    expect(counters.transferHolds).toBe(1);
  });

  it('does not run the gate when disabled', async () => {
    const counters = makeCounters();
    const clock = new FakeClock();
    const actor = new CallActor({
      campaignId: 'camp-1',
      targetCallId: 'call-1',
      targetName: 'Driver Mike',
      goal: 'Check in',
      hardConstraints: [],
      disclosureText: 'Disclosure',
      sttHints: [],
      initialBlackboard: makeBlackboard(),
      clock,
      llm: makeCountingLlm(counters),
      logger: createLogger('silent'),
      coordinator: makeCoordinator(counters, 'DIALING'),
      sendFrame: () => {},
    });
    await actor.handleFrame({
      type: 'setup',
      sessionId: 'sess-1',
      callSid: 'CA123',
      connectionType: 'reconnect',
    });
    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I have a breakdown' });
    expect(counters.llmCalls).toBe(1);
    expect(counters.escalations).toBe(0);
  });
});

describe('freight tool surface', () => {
  it('never exposes a money or route approval tool to the LLM', () => {
    const toolNames = CallActorToolCallSchema.options.map(
      (option) => option.shape.tool.value,
    );
    expect(toolNames).not.toContain('approve_rate_change');
    expect(toolNames).not.toContain('authorize_route_change');
    expect(toolNames).not.toContain('approve_detention_pay');
    expect(toolNames).toContain('confirm_critical_readback');
  });
});
