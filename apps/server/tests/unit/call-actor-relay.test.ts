import { describe, expect, it, vi } from 'vitest';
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

function makeBlackboard(version = 1): SharedBlackboard {
  return {
    campaign_id: 'camp-1',
    status: 'ACTIVE',
    blackboard_version: version,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

function makeMockLlm(): LlmGateway {
  return {
    async generateStructuredJson() {
      throw new Error('Not used in CallActor relay unit test');
    },
    async *streamChat(_request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
      yield { text: '', done: true };
    },
  };
}

function makeMockCoordinator(version = 1): CoordinatorPort {
  return {
    async reportFact() {
      return { blackboard: makeBlackboard(version + 1) };
    },
    async requestCommitLock() {
      return { granted: true, blackboard: makeBlackboard(version) };
    },
    async confirmCommit() {
      return { confirmed: true, blackboard: makeBlackboard(version) };
    },
    async escalateToUser() {
      return 'DISPATCHER_AVAILABLE';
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

function makeActor(session: ScriptedVoiceSession): CallActor {
  return new CallActor({
    campaignId: 'camp-1',
    targetCallId: 'call-1',
    targetName: 'Driver One',
    goal: 'Check in on load',
    hardConstraints: [],
    disclosureText: 'Automated check-in.',
    sttHints: [],
    initialBlackboard: makeBlackboard(1),
    clock: new FakeClock(),
    llm: makeMockLlm(),
    logger: createLogger('silent'),
    coordinator: makeMockCoordinator(1),
    session,
  });
}

describe('CallActor.relayDispatcherMessage', () => {
  it('returns false and does not speak when closed', async () => {
    const session = new ScriptedVoiceSession();
    const actor = makeActor(session);
    actor.close();

    const ok = await actor.relayDispatcherMessage('Head to dock 4');

    expect(ok).toBe(false);
    expect(session.frames).toHaveLength(0);
    expect(actor.getTurns()).toHaveLength(0);
  });

  it('returns false and does not speak when noteTaker is active', async () => {
    const session = new ScriptedVoiceSession();
    const actor = makeActor(session);
    actor.enterNoteTakerMode({
      postNote: async () => undefined,
    });

    const ok = await actor.relayDispatcherMessage('Head to dock 4');

    expect(ok).toBe(false);
    expect(session.frames).toHaveLength(0);
    expect(actor.getTurns()).toHaveLength(0);
  });

  it('returns false for whitespace-only messages', async () => {
    const session = new ScriptedVoiceSession();
    const actor = makeActor(session);

    const ok = await actor.relayDispatcherMessage('   ');

    expect(ok).toBe(false);
    expect(session.frames).toHaveLength(0);
    expect(actor.getTurns()).toHaveLength(0);
  });

  it('does not push to turns if session.speak throws', async () => {
    const session = new ScriptedVoiceSession();
    vi.spyOn(session, 'speak').mockRejectedValueOnce(new Error('socket closed'));
    const actor = makeActor(session);

    await expect(actor.relayDispatcherMessage('Dock changed to 7')).rejects.toThrow(
      'socket closed',
    );
    expect(actor.getTurns()).toHaveLength(0);
  });

  it('speaks message, records turn after speak resolves, and returns true', async () => {
    const session = new ScriptedVoiceSession();
    const actor = makeActor(session);

    const ok = await actor.relayDispatcherMessage('  Dock changed to 7  ');

    expect(ok).toBe(true);
    expect(session.frames).toEqual([
      {
        type: 'text',
        token: 'Message from dispatch: Dock changed to 7',
        last: true,
        interruptible: true,
        preemptible: false,
      },
    ]);
    expect(actor.getTurns()).toEqual([
      {
        role: 'assistant',
        content: 'Message from dispatch: Dock changed to 7',
      },
    ]);
  });
});
