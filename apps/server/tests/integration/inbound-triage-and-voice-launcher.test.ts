import { describe, expect, it, vi } from 'vitest';
import type {
  CallActorToolCall,
  CampaignSpec,
  SharedBlackboard,
} from '@swarm-voice/contracts';
import { CallCheckpointSchema } from '@swarm-voice/contracts';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import { CommandInboxRepo } from '../../src/infra/db/repositories/command-inbox.repo.js';
import { CampaignRepo } from '../../src/infra/db/repositories/campaign.repo.js';
import { UserEndpointRepo } from '../../src/infra/db/repositories/user-endpoint.repo.js';
import { HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import { HitlDialRepo } from '../../src/infra/db/repositories/hitl-dial.repo.js';
import { OutboxRepo } from '../../src/infra/db/repositories/outbox.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import { campaignPinDigest } from '../../src/infra/security/campaign-pin.js';
import { CallActor } from '../../src/modules/call-actor/call-actor.js';
import type { CoordinatorPort } from '../../src/modules/call-actor/tool-executor.js';
import { CallbackRecovery } from '../../src/modules/channel-router/callback-recovery.js';
import { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { GoalCompilerService } from '../../src/modules/goal-compiler/goal-compiler.service.js';
import { InboundTriageService } from '../../src/modules/inbound-triage/inbound-triage.service.js';
import { VoiceLaunchService } from '../../src/modules/coordinator/voice-launch.js';
import { PluginRegistry } from '../../src/modules/plugins/plugin-registry.js';
import { QuoteSwarmPlugin } from '../../src/modules/plugins/presets/quote-swarm.plugin.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';
import { ScriptedVoiceSession } from '../harness/scripted-voice-session.js';

const TWILIO_NUMBER = '+15550001111';

function makeSpec(campaignId: string): CampaignSpec {
  return {
    campaign_id: campaignId,
    plugin_id: 'quote-swarm',
    goal: 'Collect a brake quote',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14_000,sms_fallback: false,
    },
    targets: [{ id: 't1', name: 'Bay Auto', phone: '+14155550101' }],
    max_concurrency: 1,
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
  };
}

class ToolCallingLlm implements LlmGateway {
  private readonly queue: CallActorToolCall[][] = [];

  public enqueue(calls: readonly CallActorToolCall[]): void {
    this.queue.push([...calls]);
  }

  public async generateStructuredJson<TOutput>(): Promise<TOutput> {
    throw new Error('Not used');
  }

  public async *streamChat(
    _request: LlmStreamChatRequest,
  ): AsyncIterable<LlmStreamChunk> {
    const calls = this.queue.shift() ?? [];
    if (calls.length > 0) {
      yield { text: '', done: false, toolCalls: calls };
    }
    yield { text: '', done: true };
  }
}

async function seedCampaign(
  harness: TestHarness,
  campaignId: string,
): Promise<void> {
  await harness.coordinator.createCampaign(makeSpec(campaignId));
  await harness.db.transaction(async (tx) => {
    await new RoutingRepo().upsertRoute(tx, {
      twilio_number: TWILIO_NUMBER,
      remote_endpoint: '+14155550101',
      route_role: 'COUNTERPARTY',
      route_kind: 'voice',
      campaign_id: campaignId,
      target_call_id: `${campaignId}:t1`,
      expires_at: '2027-01-01T00:00:00.000Z',
      created_at: '2026-12-02T11:00:00.000Z',
    });
    const repo = new CheckpointRepo();
    const row = await repo.findById(tx, `${campaignId}:t1`);
    if (row === null) { throw new Error('missing checkpoint'); }
    const checkpoint = CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json));
    await repo.upsert(tx, {
      ...row,
      checkpoint_json: JSON.stringify({
        ...checkpoint,
        resume_anchor: {
          turn_index: 2,
          summary: 'Quote discussed with Dana',
          contact_name: 'Dana Reyes',
          captured_at: '2026-12-02T11:30:00.000Z',
        },
      }),
    });
  });
}

function makeService(
  harness: TestHarness,
  voiceLaunchService: VoiceLaunchService,
): InboundTriageService {
  const hitlEscalator = new HitlEscalatorService({
    clock: harness.clock,
    db: harness.db,
    hitlRepo: new HitlRepo(),
    hitlDialRepo: new HitlDialRepo(),
    timerRepo: new TimerRepo(),
    twilio: harness.twilio,
    coordinator: harness.coordinator,
    logger: harness.logger,
    fromNumber: TWILIO_NUMBER,
    twimlBaseUrl: 'https://example.test',
    statusCallbackUrl: 'https://example.test/v1/webhooks/twilio/status',
    ringTimeoutSec: 14,
  });
  return new InboundTriageService({
    db: harness.db,
    clock: harness.clock,
    callerNumber: '+15552223333',
    twilioNumber: TWILIO_NUMBER,
    routingRepo: new RoutingRepo(),
    userEndpointRepo: new UserEndpointRepo(),
    campaignRepo: new CampaignRepo(),
    hitlRepo: new HitlRepo(),
    callbackRecovery: new CallbackRecovery({
      db: harness.db,
      clock: harness.clock,
      campaignRepo: new CampaignRepo(),
      checkpointRepo: new CheckpointRepo(),
      routingRepo: new RoutingRepo(),
    }),
    coordinator: harness.coordinator,
    hitlEscalator,
    goalCompiler: new GoalCompilerService(
      harness.llm,
      new PluginRegistry([new QuoteSwarmPlugin()]),
    ),
    policyGate: new PolicyGateService({
      suppressionRepo: new SuppressionRepo(),
      clock: harness.clock,
      callingWindowStartHour: 0,
      callingWindowEndHour: 24,
    }),
    voiceLaunch: voiceLaunchService,
    publicBaseUrl: 'https://example.test',
  });
}

function makeCoordinatorPort(blackboard: SharedBlackboard): {
  readonly port: CoordinatorPort;
  readonly reportFact: ReturnType<typeof vi.fn>;
  readonly requestCommitLock: ReturnType<typeof vi.fn>;
} {
  const reportFact = vi.fn(async () => ({ blackboard }));
  const requestCommitLock = vi.fn(async () => ({
    granted: true,
    blackboard,
    leaseToken: 'lease-1',
    lockExpiresAt: '2026-12-02T12:01:00.000Z',
  }));
  const port: CoordinatorPort = {
    reportFact,
    requestCommitLock,
    confirmCommit: async () => ({ confirmed: false, blackboard }),
    renewCommitLock: async () => ({ renewed: false, blackboard }),
    releaseCommitLock: async () => ({ released: false, blackboard }),
    enterRemoteHold: async () => ({ blackboard }),
    resumeRemoteHold: async () => ({ blackboard }),
    escalateToUser: async () => 'DISPATCHER_AVAILABLE',
    scheduleCallback: async () => {},
    endCall: async () => {},
  };
  return { port, reportFact, requestCommitLock };
}

describe('Inbound triage and voice launcher', () => {
  it('recovers a callback and continues quote extraction and commit-lock acquisition', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_rec');
      const voiceLaunch = new VoiceLaunchService({
        db: harness.db,
        inboxRepo: new CommandInboxRepo(),
        outboxRepo: new OutboxRepo(),
        clock: harness.clock,
        onLaunchConfirmed: async () => ({}),
      });
      const service = makeService(harness, voiceLaunch);
      const recovered = await service.recoverCallback({ contactName: 'Dana' });
      expect(recovered.kind).toBe('UNIQUE');
      if (recovered.kind !== 'UNIQUE') { throw new Error('expected unique'); }
      if (recovered.blackboard === undefined || recovered.checkpoint === undefined) {
        throw new Error('unique recovery must include checkpoint and blackboard');
      }
      const recoveredBlackboard = recovered.blackboard;
      const recoveredCheckpoint = recovered.checkpoint;
      expect(recoveredCheckpoint.resume_anchor?.contact_name).toBe('Dana Reyes');

      const llm = new ToolCallingLlm();
      const { port, reportFact, requestCommitLock } =
        makeCoordinatorPort(recoveredBlackboard);
      const session = new ScriptedVoiceSession();
      const actor = new CallActor({
        campaignId: 'cmp_rec',
        targetCallId: 'cmp_rec:t1',
        targetName: 'Bay Auto',
        goal: recovered.goal ?? 'Collect a brake quote',
        hardConstraints: [...(recovered.hardConstraints ?? [])],
        disclosureText: 'This call is recorded.',
        sttHints: [],
        initialBlackboard: recoveredBlackboard,
        clock: harness.clock,
        llm,
        logger: createLogger('silent'),
        coordinator: port,
        session,
      });
      actor.seedResumeSummary(recoveredCheckpoint.resume_anchor?.summary ?? '');
      session.emitSetup({
        sessionId: 'sess_rec',
        connectionType: 'initial',
      });
      llm.enqueue([
        {
          tool: 'report_fact',
          fact_key: 'price',
          fact_value: 250,
          confidence: 1,
        },
        {
          tool: 'request_commit_lock',
          blackboard_version: 1,
          summary: 'Lowest quote',
        },
      ]);
      await session.emitUtterance('The price is 250 dollars, can you book it?');

      expect(reportFact).toHaveBeenCalledTimes(1);
      expect(reportFact.mock.calls[0]?.[0]).toMatchObject({
        campaignId: 'cmp_rec',
        targetCallId: 'cmp_rec:t1',
        factKey: 'price',
        factValue: 250,
      });
      expect(requestCommitLock).toHaveBeenCalledTimes(1);
      actor.close();
    } finally {
      await harness.close();
    }
  });

  it('policy-checks a voice launch and enqueues one owner verification call', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_rec');
      const onLaunchConfirmed = vi.fn(async () => ({ pin: '4321' }));
      const voiceLaunch = new VoiceLaunchService({
        db: harness.db,
        inboxRepo: new CommandInboxRepo(),
        outboxRepo: new OutboxRepo(),
        clock: harness.clock,
        onLaunchConfirmed,
      });
      harness.llm.enqueueStructuredResponse({
        hard_constraints: [],
        ranking_rules: [],
        stt_hints: [],
      });
      const service = makeService(harness, voiceLaunch);
      const first = await service.startVoiceLaunch({
        goal: 'Find a same-day brake quote',
        targets: ['browser line 1'],
        confirmed: true,
      });
      expect(first.accepted).toBe(true);
      expect(onLaunchConfirmed).not.toHaveBeenCalled();

      const outbox = await harness.db.query<{ effect_type: string }>(
        'SELECT effect_type FROM effect_outbox',
      );
      expect(outbox).toEqual([{ effect_type: 'DIAL_OWNER_VERIFICATION' }]);

      harness.llm.enqueueStructuredResponse({
        hard_constraints: [],
        ranking_rules: [],
        stt_hints: [],
      });
      const blocked = await service.startVoiceLaunch({
        goal: 'Find a brake quote',
        targets: ['+911'],
        confirmed: true,
      });
      expect(blocked.accepted).toBe(false);
      const outboxAfter = await harness.db.query<{ effect_type: string }>(
        'SELECT effect_type FROM effect_outbox',
      );
      expect(outboxAfter).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it('creates and discovers the campaign only after parallel launch verification', async () => {
    const harness = await createTestHarness();
    try {
      await seedCampaign(harness, 'cmp_rec');
      const onLaunchConfirmed = vi.fn(async (spec: CampaignSpec) => {
        const pin = '4321';
        await harness.coordinator.createCampaign(
          spec,
          `voice-launch:${spec.campaign_id}`,
          spec,
          campaignPinDigest(spec.campaign_id, pin),
        );
        return { pin };
      });
      const voiceLaunch = new VoiceLaunchService({
        db: harness.db,
        inboxRepo: new CommandInboxRepo(),
        outboxRepo: new OutboxRepo(),
        clock: harness.clock,
        onLaunchConfirmed,
      });
      harness.llm.enqueueStructuredResponse({
        hard_constraints: [],
        ranking_rules: [],
        stt_hints: [],
      });
      const service = makeService(harness, voiceLaunch);
      const started = await service.startVoiceLaunch({
        goal: 'Find two same-day brake quotes',
        targets: ['browser line 1', '+14155550101'],
        confirmed: true,
      });
      expect(started.accepted).toBe(true);
      expect(await harness.coordinator.listRecentCampaigns()).toHaveLength(1);

      const commands = await harness.db.query<{ command_id: string }>(
        "SELECT command_id FROM campaign_commands WHERE command_type = 'VOICE_LAUNCH_INTENT'",
      );
      const intentId = commands[0]?.command_id;
      if (intentId === undefined) { throw new Error('missing intent'); }
      const verified = await voiceLaunch.handleVerificationOutcome({
        intentId,
        outcome: 'CONFIRMED_DTMF_1',
      });
      expect(verified.launched).toBe(true);
      expect(verified.pin).toBe('4321');
      expect(onLaunchConfirmed).toHaveBeenCalledTimes(1);

      const recent = await harness.coordinator.listRecentCampaigns();
      expect(recent).toHaveLength(2);
      const launched = recent.find(
        (campaign) => campaign.campaign_id !== 'cmp_rec',
      );
      if (launched === undefined) { throw new Error('missing campaign'); }
      const spec = await harness.coordinator.getCampaignSpec(launched.campaign_id);
      expect(spec.targets).toHaveLength(2);
      expect(spec.targets[0]?.phone).toBe('client:browser-line-1');
      expect(spec.targets[1]?.phone).toBe('+14155550101');
    } finally {
      await harness.close();
    }
  });
});
