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
  RebindableRelayActor,
} from '../../src/modules/call-actor/inbound-triage-port.js';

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

function makeStubActor(): RebindableRelayActor & {
  readonly frames: unknown[];
} {
  const frames: unknown[] = [];
  return {
    frames,
    handleFrame: vi.fn(async (raw: unknown) => {
      frames.push(raw);
    }),
    getRelaySessionId: () => 'sess_1',
    tickTimers: () => {},
    close: () => {},
    onAmdHumanDetected: () => {},
  };
}

interface ActorFixture {
  readonly actor: InboundTriageActor;
  readonly llm: RecordingLlm;
  readonly frames: string[];
  readonly stub: ReturnType<typeof makeStubActor> | undefined;
}

function makeActor(
  mode: 'INBOUND_TRIAGE' | 'USER_HITL',
  port: InboundTriagePort,
  options: { readonly withFactory?: boolean } = {},
): ActorFixture {
  const llm = new RecordingLlm();
  const frames: string[] = [];
  const stub = makeStubActor();
  const actor = new InboundTriageActor({
    mode,
    callerNumber: '+15552223333',
    twilioNumber: '+15550001111',
    clock: new FakeClock('2026-12-02T12:00:00.000Z'),
    llm,
    logger: createLogger('silent'),
    port,
    sendFrame: (frame) => {
      frames.push(frame);
    },
    ...(options.withFactory === true
      ? {
          createCounterpartyActor: () => stub,
        }
      : {}),
  });
  return {
    actor,
    llm,
    frames,
    stub: options.withFactory === true ? stub : undefined,
  };
}

async function setup(actor: InboundTriageActor): Promise<void> {
  await actor.handleFrame({
    type: 'setup',
    sessionId: 'sess_1',
    callSid: 'CA_1',
    connectionType: 'initial',
  });
}

async function enterPin(actor: InboundTriageActor, pin: string): Promise<void> {
  for (const digit of pin) {
    await actor.handleFrame({ type: 'dtmf', digit });
  }
}

describe('InboundTriageActor', () => {
  it('withholds authorized tools until the PIN is verified by DTMF', async () => {
    const port = makePort();
    const { actor, llm } = makeActor('INBOUND_TRIAGE', port);
    await setup(actor);

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'hello' });
    expect(
      llm.requests[0]?.tools?.map((tool) => tool.name),
    ).toEqual(['verify_user_pin']);

    await enterPin(actor, '1234');
    expect(port.verifyCampaignPin).toHaveBeenCalledWith('1234');
    expect(actor.isPinVerified()).toBe(true);

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'what now' });
    const names = llm.requests[1]?.tools?.map((tool) => tool.name) ?? [];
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
    const { actor, frames } = makeActor('USER_HITL', port);
    await setup(actor);
    await enterPin(actor, '0000');
    await enterPin(actor, '0000');
    await enterPin(actor, '0000');

    expect(actor.isPinLocked()).toBe(true);
    expect(frames.join('\n')).toContain('Control Room');
    expect(frames.join('\n')).not.toContain('cmp_1');
    expect(frames.join('\n')).not.toContain('0000');

    await enterPin(actor, '1234');
    expect(port.verifyCampaignPin).toHaveBeenCalledTimes(3);
    expect(actor.isPinVerified()).toBe(false);
  });

  it('does not offer launch or recovery tools in USER_HITL mode', async () => {
    const { actor, llm } = makeActor('USER_HITL', makePort());
    await setup(actor);
    await enterPin(actor, '1234');
    await actor.handleFrame({ type: 'prompt', voicePrompt: 'answer the question' });
    const names = llm.requests[0]?.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('resolve_hitl_voice');
    expect(names).not.toContain('recover_callback');
    expect(names).not.toContain('start_voice_launch');
  });

  it('rebinds to a recovered callback and delegates later frames', async () => {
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
    const { actor, llm, stub } = makeActor('INBOUND_TRIAGE', port, {
      withFactory: true,
    });
    await setup(actor);
    llm.enqueue([
      { text: '', toolCalls: [{ tool: 'recover_callback', contact_name: 'Dana' }] },
    ]);
    await actor.handleFrame({ type: 'prompt', voicePrompt: 'I am returning a call' });
    expect(actor.isRebound()).toBe(true);
    expect(port.recoverCallback).toHaveBeenCalledWith({
      contactName: 'Dana',
    });

    await actor.handleFrame({ type: 'prompt', voicePrompt: 'continue' });
    expect(stub?.handleFrame).toHaveBeenCalledWith({
      type: 'prompt',
      voicePrompt: 'continue',
    });
  });
});
