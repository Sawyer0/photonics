import { describe, expect, it } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import { CallActor } from '../../src/modules/call-actor/call-actor.js';
import { assemblePrompt, spellPhoneDigits } from '../../src/modules/call-actor/prompt-assembler.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';

const CAMPAIGN_ID = 'cmp_hold';
const CALL_ID = `${CAMPAIGN_ID}:t1`;

function makeSpec(): Parameters<TestHarness['coordinator']['createCampaign']>[0] {
  return {
    campaign_id: CAMPAIGN_ID,
    plugin_id: 'quote-swarm',
    goal: 'Collect a brake pad quote',
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: { ring_timeout_ms: 14_000, coalesce_window_ms: 2_000, sms_fallback: false },
    targets: [{ id: 't1', name: 'Bay Auto', phone: '+14155550101' }],
    max_concurrency: 1,
  };
}

function makeBlackboard(version = 1): SharedBlackboard {
  return {
    campaign_id: CAMPAIGN_ID,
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

function makeMockLlm(chunks: readonly string[]): LlmGateway {
  return {
    async generateStructuredJson() {
      throw new Error('Not used');
    },
    async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
      for (const text of chunks) {
        if (request.signal?.aborted) { return; }
        yield { text, done: false };
      }
    },
  };
}

interface Spies {
  readonly entered: Array<{ reason?: string }>;
  resumed: number;
}

function makeMockCoordinator(spies: Spies): CoordinatorPort {
  return {
    async reportFact() { return { blackboard: makeBlackboard() }; },
    async requestCommitLock() { return { granted: false, blackboard: makeBlackboard() }; },
    async confirmCommit() { return { confirmed: false, blackboard: makeBlackboard() }; },
    async renewCommitLock() { return { renewed: false, blackboard: makeBlackboard() }; },
    async releaseCommitLock() { return { released: false, blackboard: makeBlackboard() }; },
    async enterRemoteHold(input) {
      spies.entered.push({
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });
      return { blackboard: makeBlackboard() };
    },
    async resumeRemoteHold() {
      spies.resumed += 1;
      return { blackboard: makeBlackboard() };
    },
    async escalateToUser() {
      return 'DIALING';
    },
    async scheduleCallback() {},
    async endCall() {},
  };
}

function makeActor(clock: FakeClock, spies: Spies, frames: string[]): CallActor {
  return new CallActor({
    campaignId: CAMPAIGN_ID,
    targetCallId: CALL_ID,
    targetName: 'Bay Auto',
    goal: 'Collect a brake pad quote',
    hardConstraints: [],
    disclosureText: 'This call is recorded.',
    sttHints: [],
    initialBlackboard: makeBlackboard(),
    clock,
    llm: makeMockLlm(['unexpected model reply']),
    logger: createLogger('silent'),
    coordinator: makeMockCoordinator(spies),
    sendFrame: (frame) => { frames.push(frame); },
  });
}

describe('Integration: remote hold and transfer', () => {
  it('persists bounded remote-hold deadlines, resumes in place, and schedules a callback on timeout', async () => {
    const harness = await createTestHarness('2026-12-02T12:00:00.000Z');
    try {
      await harness.coordinator.createCampaign(makeSpec());

      await harness.coordinator.enterRemoteHold({
        campaignId: CAMPAIGN_ID,
        targetCallId: CALL_ID,
        reason: 'Queue',
        maxWaitSec: 500,
      });

      const held = await harness.coordinator.getCallCheckpoint(CALL_ID);
      expect(held?.status).toBe('ON_REMOTE_HOLD');

      const startedEvents = (await harness.coordinator.listCampaignEvents(CAMPAIGN_ID))
        .filter((event) => event.type === 'REMOTE_HOLD_STARTED');
      expect(startedEvents).toHaveLength(1);
      const started = startedEvents[0];
      if (started?.type !== 'REMOTE_HOLD_STARTED') { throw new Error('missing hold event'); }
      expect(started.expires_at).toBe('2026-12-02T12:03:00.000Z');

      await harness.coordinator.resumeRemoteHold(CAMPAIGN_ID, CALL_ID);
      const resumed = await harness.coordinator.getCallCheckpoint(CALL_ID);
      expect(resumed?.status).toBe('IN_PROGRESS');

      await harness.coordinator.enterRemoteHold({
        campaignId: CAMPAIGN_ID,
        targetCallId: CALL_ID,
        maxWaitSec: 60,
      });
      harness.clock.advanceByMs(61_000);
      await harness.coordinator.expireRemoteHold(CAMPAIGN_ID, CALL_ID);

      const afterTimeout = await harness.coordinator.getCallCheckpoint(CALL_ID);
      expect(afterTimeout?.status).toBe('CALLBACK_SCHEDULED');
      const events = await harness.coordinator.listCampaignEvents(CAMPAIGN_ID);
      expect(events.some((event) => event.type === 'CALLBACK_SCHEDULED')).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it('marks a timed-out hold FAILED when no attempts remain', async () => {
    const harness = await createTestHarness('2026-12-02T12:00:00.000Z');
    try {
      await harness.coordinator.createCampaign(makeSpec());
      const checkpointRepo = new CheckpointRepo();
      await harness.db.transaction(async (tx) => {
        const row = await checkpointRepo.findById(tx, CALL_ID);
        if (row === null) { throw new Error('missing checkpoint'); }
        const checkpoint = JSON.parse(row.checkpoint_json) as Record<string, unknown>;
        checkpoint['attempt_count'] = 3;
        await checkpointRepo.upsert(tx, {
          ...row,
          attempt_count: 3,
          checkpoint_json: JSON.stringify(checkpoint),
          updated_at: '2026-12-02T12:00:00.000Z',
        });
      });

      await harness.coordinator.enterRemoteHold({
        campaignId: CAMPAIGN_ID,
        targetCallId: CALL_ID,
        maxWaitSec: 30,
      });
      harness.clock.advanceByMs(31_000);
      await harness.coordinator.expireRemoteHold(CAMPAIGN_ID, CALL_ID);

      const failed = await harness.coordinator.getCallCheckpoint(CALL_ID);
      expect(failed?.status).toBe('FAILED');
      const events = await harness.coordinator.listCampaignEvents(CAMPAIGN_ID);
      expect(events.some((event) => event.type === 'CALLBACK_SCHEDULED')).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it('recognizes hold boilerplate, pauses speech, and restores timing on return', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const spies: Spies = { entered: [], resumed: 0 };
    const frames: string[] = [];
    const actor = makeActor(clock, spies, frames);

    await actor.handleFrame({
      type: 'setup',
      sessionId: 'sess_1',
      callSid: 'CA_1',
      connectionType: 'initial',
    });

    await actor.handleFrame({
      type: 'prompt',
      voicePrompt: 'Your call is important to us. Please continue to hold.',
    });

    expect(actor.isOnRemoteHold()).toBe(true);
    expect(spies.entered).toHaveLength(1);
    expect(actor.getHoldUtterances()).toHaveLength(1);
    const holdFrame = frames.map((frame) => JSON.parse(frame) as Record<string, unknown>)
      .find((frame) => frame['type'] === 'config');
    expect(holdFrame).toEqual({
      type: 'config',
      session: { speechTimeout: '5000', turnMinSilence: '1500' },
    });
    expect(
      frames.map((frame) => JSON.parse(frame) as Record<string, unknown>)
        .some((frame) => frame['type'] === 'text' && frame['token'] === 'unexpected model reply'),
    ).toBe(false);

    await actor.handleFrame({
      type: 'prompt',
      voicePrompt: 'Hi, thanks for waiting. How can I help you today?',
    });

    expect(actor.isOnRemoteHold()).toBe(false);
    expect(spies.resumed).toBe(1);
    const restored = frames.map((frame) => JSON.parse(frame) as Record<string, unknown>)
      .filter((frame) => frame['type'] === 'config');
    expect(restored[restored.length - 1]).toEqual({
      type: 'config',
      session: { speechTimeout: '2000', turnMinSilence: '300' },
    });
    expect(
      frames.map((frame) => JSON.parse(frame) as Record<string, unknown>)
        .some((frame) => frame['type'] === 'text'
          && String(frame['token']).includes('Thanks for holding')),
    ).toBe(true);
    actor.close();
  });

  it('includes caller ID in E.164 and spoken digits and asks for callback contact details', () => {
    const assembled = assemblePrompt({
      goal: 'Collect quotes',
      targetName: 'Bay Auto',
      targetCallId: CALL_ID,
      hardConstraints: [],
      turns: [],
      blackboard: makeBlackboard(),
      callerIdE164: '+15551234567',
      collectContactDetails: true,
    });

    expect(assembled.zone1System).toContain('CALLBACK NUMBER: +15551234567');
    expect(assembled.zone1System).toContain('Say it as: plus one five five five one two three four five six seven');
    expect(assembled.zone1System).toContain('Never escalate to the campaign owner just to obtain this number.');
    expect(assembled.zone1System).toContain('contact');
    expect(assembled.zone1System).toContain('never invent them');
    expect(spellPhoneDigits('+15551234567')).toBe(
      'plus one five five five one two three four five six seven',
    );
  });
});
