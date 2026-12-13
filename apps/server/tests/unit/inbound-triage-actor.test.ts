import { describe, expect, it, vi } from 'vitest';
import type {
  CallActorToolCall,
  CallCheckpoint,
  InboundTriageToolCall,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import { FakeClock } from '../../src/infra/clock.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import { InboundTriageActor } from '../../src/modules/call-actor/inbound-triage-actor.js';
import type {
  CallbackRecoveryView,
  InboundTriagePort,
  RebindableVoiceActor,
} from '../../src/modules/call-actor/inbound-triage-port.js';
import { ScriptedVoiceSession } from '../harness/scripted-voice-session.js';

interface ScriptedChunk {
  readonly text: string;
  readonly toolCalls?: readonly (CallActorToolCall | InboundTriageToolCall)[];
}

class RecordingLlm implements LlmGateway {
  public readonly requests: LlmStreamChatRequest[] = [];
  private readonly queue: ScriptedChunk[][] = [];

  public enqueue(chunks: readonly ScriptedChunk[]): void {
    this.queue.push([...chunks]);
  }

  public async generateStructuredJson<TOutput>(): Promise<TOutput> {
    throw new Error('Not used in triage tests');
  }

  public async *streamChat(
    request: LlmStreamChatRequest,
  ): AsyncIterable<LlmStreamChunk> {
    this.requests.push(request);
    const chunks = this.queue.shift() ?? [{ text: 'ok' }];
    for (const chunk of chunks) {
      yield {
        text: chunk.text,
        done: false,
        ...(chunk.toolCalls !== undefined ? { toolCalls: chunk.toolCalls } : {}),
      };
    }
    yield { text: '', done: true };
  }
}

function makeBlackboard(): SharedBlackboard {
  return {
    campaign_id: 'cmp_1',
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

function makeCheckpoint(): CallCheckpoint {
  return {
    target_call_id: 'cmp_1:t1',
    campaign_id: 'cmp_1',
    target_id: 't1',
    target_name: 'Bay Auto',
    target_phone: '+14155550101',
    status: 'IN_PROGRESS',
    counterparty_type: 'HUMAN',
    attempt_count: 1,
    last_blackboard_version: 1,
    facts: { price: 200 },
    caveats: [],
    resume_anchor: null,
    callback_at: null,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

function makePort(overrides: Partial<InboundTriagePort> = {}): InboundTriagePort {
  return {
    resolveCallerProfile: vi.fn(async () => ({
      kind: 'UNKNOWN' as const,
      displayName: 'New driver',
      carrier: null,
      loadId: null,
      lane: null,
    })),
    recoverCallback: vi.fn(
      async (): Promise<CallbackRecoveryView> => ({
        kind: 'NONE',
        candidates: [],
      }),
    ),
    verifyCampaignPin: vi.fn(async (pin: string) => ({
      verified: pin === '1234',
      locked: false,
    })),
    getAuthorizedSwarmStatus: vi.fn(async () => null),
    resolveHitlVoice: vi.fn(async () => ({ resolved: true, reason: 'ANSWERED' })),
    startVoiceLaunch: vi.fn(async () => ({
      accepted: false,
      reason: 'not configured',
    })),
    ...overrides,
  };
}

interface StubActor extends RebindableVoiceActor {
  readonly utterances: string[];
}

function makeStubActor(): StubActor {
  const utterances: string[] = [];
  return {
    utterances,
    tickTimers: () => {},
    close: () => {},
    onAmdHumanDetected: () => {},
  };
}

interface ActorFixture {
  readonly actor: InboundTriageActor;
  readonly llm: RecordingLlm;
  readonly session: ScriptedVoiceSession;
  readonly stub: StubActor | undefined;
}

function makeActor(
  mode: 'INBOUND_TRIAGE' | 'USER_HITL',
  port: InboundTriagePort,
  options: { readonly withFactory?: boolean } = {},
): ActorFixture {
  const llm = new RecordingLlm();
  const session = new ScriptedVoiceSession();
  const stub = makeStubActor();
  const actor = new InboundTriageActor({
    mode,
    callerNumber: '+15552223333',
    twilioNumber: '+15550001111',
    clock: new FakeClock('2026-12-02T12:00:00.000Z'),
    llm,
    logger: createLogger('silent'),
    port,
    session,
    ...(options.withFactory === true
      ? {
          createCounterpartyActor: (_binding, delegatedSession) => {
            delegatedSession.onUtterance(async (text) => {
              stub.utterances.push(text);
            });
            return stub;
          },
        }
      : {}),
  });
  return {
    actor,
    llm,
    session,
    stub: options.withFactory === true ? stub : undefined,
  };
}

function setup(fixture: ActorFixture): void {
  fixture.session.emitSetup({ sessionId: 'sess_1', connectionType: 'initial' });
}

async function enterPin(fixture: ActorFixture, pin: string): Promise<void> {
  for (const digit of pin) {
    await fixture.session.emitDtmf(digit);
  }
}

function spokenText(session: ScriptedVoiceSession): string {
  return session.frames
    .filter((frame) => frame.type === 'text')
    .map((frame) => (frame.type === 'text' ? frame.token : ''))
    .join('\n');
}

describe('InboundTriageActor', () => {
  it('withholds authorized tools until the PIN is verified by DTMF', async () => {
    const port = makePort();
    const fixture = makeActor('INBOUND_TRIAGE', port);
    setup(fixture);

    await fixture.session.emitUtterance('hello');
    expect(
      fixture.llm.requests[0]?.tools?.map((tool) => tool.name),
    ).toEqual(['verify_user_pin']);

    await enterPin(fixture, '1234');
    expect(port.verifyCampaignPin).toHaveBeenCalledWith('1234');
    expect(fixture.actor.isPinVerified()).toBe(true);

    await fixture.session.emitUtterance('what now');
    const names = fixture.llm.requests[1]?.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('check_user_swarms');
    expect(names).toContain('resolve_hitl_voice');
    expect(names).toContain('recover_callback');
    expect(names).toContain('start_voice_launch');
  });

  it('gives a neutral denial after three failed PINs and stops accepting them', async () => {
    let failures = 0;
    const port = makePort({
      verifyCampaignPin: vi.fn(async () => {
        failures += 1;
        return { verified: false, locked: failures >= 3 };
      }),
    });
    const fixture = makeActor('USER_HITL', port);
    setup(fixture);
    await enterPin(fixture, '0000');
    await enterPin(fixture, '0000');
    await enterPin(fixture, '0000');

    expect(fixture.actor.isPinLocked()).toBe(true);
    const spoken = spokenText(fixture.session);
    expect(spoken).toContain('Control Room');
    expect(spoken).not.toContain('cmp_1');
    expect(spoken).not.toContain('0000');

    await enterPin(fixture, '1234');
    expect(port.verifyCampaignPin).toHaveBeenCalledTimes(3);
    expect(fixture.actor.isPinVerified()).toBe(false);
  });

  it('does not offer launch or recovery tools in USER_HITL mode', async () => {
    const fixture = makeActor('USER_HITL', makePort());
    setup(fixture);
    await enterPin(fixture, '1234');
    await fixture.session.emitUtterance('answer the question');
    const names = fixture.llm.requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('resolve_hitl_voice');
    expect(names).not.toContain('recover_callback');
    expect(names).not.toContain('start_voice_launch');
  });

  it('rebinds to a recovered callback and delegates later utterances', async () => {
    const port = makePort({
      recoverCallback: vi.fn(
        async (): Promise<CallbackRecoveryView> => ({
          kind: 'UNIQUE',
          candidates: [
            {
              campaignId: 'cmp_1',
              targetCallId: 'cmp_1:t1',
              targetName: 'Bay Auto',
              status: 'ACTIVE',
              goal: 'Collect a brake quote',
            },
          ],
          checkpoint: makeCheckpoint(),
          blackboard: makeBlackboard(),
          goal: 'Collect a brake quote',
          hardConstraints: ['price lte 300'],
        }),
      ),
    });
    const fixture = makeActor('INBOUND_TRIAGE', port, { withFactory: true });
    setup(fixture);
    fixture.llm.enqueue([
      { text: '', toolCalls: [{ tool: 'recover_callback', contact_name: 'Dana' }] },
    ]);
    await fixture.session.emitUtterance('I am returning a call');
    expect(fixture.actor.isRebound()).toBe(true);
    expect(port.recoverCallback).toHaveBeenCalledWith({ contactName: 'Dana' });

    await fixture.session.emitUtterance('continue');
    expect(fixture.stub?.utterances).toEqual(['continue']);
  });
});
