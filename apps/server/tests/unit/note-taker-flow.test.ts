import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import { createLogger } from '../../src/infra/logger.js';
import { CallActor } from '../../src/modules/call-actor/call-actor.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';
import type { LlmGateway } from '../../src/infra/llm/llm-gateway.js';
import { ScriptedVoiceSession } from '../harness/scripted-voice-session.js';
import type { SharedBlackboard } from '@swarm-voice/contracts';

function makeBlackboard(): SharedBlackboard {
  return {
    campaign_id: 'camp-1', status: 'ACTIVE', blackboard_version: 1, directive: 'CONTINUE',
    best_candidate: null, lock_state: { status: 'UNLOCKED' }, verified_user_facts: {}, active_call_count: 1,
    updated_at: '2026-12-10T12:00:00.000Z',
  };
}

function coordinator(): CoordinatorPort {
  return {
    async reportFact() { return { blackboard: makeBlackboard() }; },
    async requestCommitLock() { return { granted: false, blackboard: makeBlackboard() }; },
    async confirmCommit() { return { confirmed: false, blackboard: makeBlackboard() }; },
    async renewCommitLock() { return { renewed: false, blackboard: makeBlackboard() }; },
    async releaseCommitLock() { return { released: false, blackboard: makeBlackboard() }; },
    async enterRemoteHold() { return { blackboard: makeBlackboard() }; },
    async resumeRemoteHold() { return { blackboard: makeBlackboard() }; },
    async escalateToUser() { return 'NO_DISPATCHER_ON_SHIFT'; },
    async holdForTransfer() {},
    async scheduleCallback() {},
    async endCall() {},
  };
}

describe('CallActor note-taker mode', () => {
  it('buffers utterances and posts a single agent note without speaking', async () => {
    const clock = new FakeClock('2026-12-10T12:00:00.000Z');
    const session = new ScriptedVoiceSession();
    const notes: string[] = [];
    const llm: LlmGateway = {
      async generateStructuredJson<TOutput>(request: { schema: { parse: (v: unknown) => TOutput } }) {
        return request.schema.parse({ note: 'Driver says they are stuck at dock 4.' });
      },
      async *streamChat() { yield { text: 'should not speak', done: true }; },
    };
    const actor = new CallActor({
      campaignId: 'camp-1', targetCallId: 'call-1', targetName: 'Driver', goal: 'Check in', hardConstraints: [],
      disclosureText: 'Disclosure', sttHints: [], initialBlackboard: makeBlackboard(), clock, llm,
      logger: createLogger('silent'), coordinator: coordinator(), session, enableFreightExceptionGate: true,
    });
    session.emitSetup({ sessionId: 'sess-1', connectionType: 'reconnect' });
    actor.enterNoteTakerMode({ postNote: async (body) => { notes.push(body); } });

    await session.emitUtterance('We are stuck at dock 4');
    await session.emitUtterance('Still waiting for paperwork');
    await session.emitUtterance('Maybe 30 more minutes');

    // flush triggered by 3-utterance threshold
    await Promise.resolve();
    await Promise.resolve();

    expect(notes).toEqual(['Driver says they are stuck at dock 4.']);
    expect(session.frames.filter((f) => f.type === 'text')).toEqual([]);
  });
});
