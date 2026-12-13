import { randomUUID } from 'node:crypto';
import { CallCheckpointSchema } from '@swarm-voice/contracts';
import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '../config.js';
import { isMediaStreamsConfigured } from '../config.js';
import { buildApp } from '../app.js';
import { SystemClock } from '../infra/clock.js';
import { runMigrations } from '../infra/db/migrator.js';
import type { DbClient } from '../infra/db/client.js';
import { ConfigError } from '../infra/errors.js';
import { PostgresClient } from '../infra/db/postgres-client.js';
import { CampaignRepo } from '../infra/db/repositories/campaign.repo.js';
import { CommandInboxRepo } from '../infra/db/repositories/command-inbox.repo.js';
import { CheckpointRepo } from '../infra/db/repositories/checkpoint.repo.js';
import { IdempotencyRepo } from '../infra/db/repositories/idempotency.repo.js';
import { DispatcherHandoffRepo } from '../infra/db/repositories/dispatcher-handoff.repo.js';
import { RoutingRepo } from '../infra/db/repositories/routing.repo.js';
import { OWNER_USER_KEY, UserEndpointRepo } from '../infra/db/repositories/user-endpoint.repo.js';
import { DriverRepo } from '../infra/db/repositories/driver.repo.js';
import { DispatcherRepo } from '../infra/db/repositories/dispatcher.repo.js';
import { resolveDriverIdentity } from '../modules/channel-router/driver-identity.js';
import { resolveOnShiftDispatcher } from '../modules/dispatcher-desk/on-shift-resolver.js';
import type { DeskReplyRelay } from '../modules/dispatcher-desk/desk-thread.service.js';
import { DeskQueueService } from '../modules/dispatcher-desk/desk-queue.service.js';
import { DeskTimeoutRecovery } from '../modules/dispatcher-desk/desk-timeout-recovery.js';
import { EscalationQueueRepo } from '../infra/db/repositories/escalation-queue.repo.js';
import type { HandoffDeskLifecycle } from '../modules/hitl-escalator/handoff-outcome-recorder.js';
import { SuppressionRepo } from '../infra/db/repositories/suppression.repo.js';
import { HitlRepo } from '../infra/db/repositories/hitl.repo.js';
import { HitlDialRepo } from '../infra/db/repositories/hitl-dial.repo.js';
import { OutboxRepo } from '../infra/db/repositories/outbox.repo.js';
import { SqliteClient } from '../infra/db/sqlite-client.js';
import { GeminiProvider } from '../infra/llm/gemini-provider.js';
import type { LlmGateway } from '../infra/llm/llm-gateway.js';
import { OpenAIProvider } from '../infra/llm/openai-provider.js';
import { createLogger, type Logger } from '../infra/logger.js';
import { DeepgramSttGateway, resolveGlobalSttSocketFactory } from '../infra/stt/deepgram-stt.js';
import type { SttGateway } from '../infra/stt/stt-gateway.js';
import { DeepgramTtsGateway, resolveGlobalTtsFetch } from '../infra/tts/deepgram-tts.js';
import type { TtsGateway } from '../infra/tts/tts-gateway.js';
import { createTwilioSignatureVerifier } from '../infra/twilio/signature.js';
import { TwilioClient } from '../infra/twilio/twilio-client.js';
import { SmsSuppressedTwilioGateway } from '../infra/twilio/sms-suppressed-gateway.js';
import type { TwilioGateway } from '../infra/twilio/twilio-gateway.js';
import type { RelayRehydrationSource } from '../api/ws/conversation-relay.ws.js';
import { ActorRegistry } from '../modules/call-actor/actor-registry.js';
import type { CoordinatorPort } from '../modules/call-actor/tool-executor.js';
import { CallbackRecovery } from '../modules/channel-router/callback-recovery.js';
import { InboundRouter } from '../modules/channel-router/inbound-router.js';
import { TimerScheduler } from '../modules/channel-router/timer-scheduler.js';
import { WebhookIngestor } from '../modules/channel-router/webhook-ingestor.js';
import { ShipperNotifier } from '../modules/channel-router/shipper-notifier.js';
import { CallActor } from '../modules/call-actor/call-actor.js';
import { EventBus } from '../modules/coordinator/event-bus.js';
import { OutboxDispatcher } from '../modules/coordinator/outbox-dispatcher.js';
import { InboundTriageService } from '../modules/inbound-triage/inbound-triage.service.js';
import { VoiceLaunchService } from '../modules/coordinator/voice-launch.js';
import {
  campaignPinDigest,
  generateCampaignPin,
} from '../infra/security/campaign-pin.js';
import { OwnerVoiceNotifier } from '../modules/coordinator/owner-voice-notifier.js';
import { GoalCompilerService } from '../modules/goal-compiler/goal-compiler.service.js';
import { HitlEscalatorService } from '../modules/hitl-escalator/hitl-escalator.service.js';
import { DispatcherHandoff } from '../modules/hitl-escalator/dispatcher-handoff.js';
import { PluginRegistry } from '../modules/plugins/plugin-registry.js';
import { QuoteSwarmPlugin } from '../modules/plugins/presets/quote-swarm.plugin.js';
import { SlotHuntPlugin } from '../modules/plugins/presets/slot-hunt.plugin.js';
import { FreightSwarmPlugin } from '../modules/plugins/presets/freight-swarm.plugin.js';
import { PolicyGateService } from '../modules/policy-gate/policy-gate.service.js';
import { createCoordinatorRuntime } from './coordinator-runtime.js';

export interface ServerRuntime {
  readonly app: FastifyInstance;
  readonly db: DbClient;
  readonly logger: Logger;
  readonly timerScheduler: TimerScheduler;
}

interface RequiredTwilioConfig {
  readonly accountSid: string;
  readonly authToken: string;
  readonly fromNumber: string;
}

function requireTwilioConfig(config: ServerConfig): RequiredTwilioConfig {
  if (!config.TWILIO_ACCOUNT_SID) {
    throw new ConfigError('TWILIO_ACCOUNT_SID is required to start the server');
  }
  if (!config.TWILIO_AUTH_TOKEN) {
    throw new ConfigError('TWILIO_AUTH_TOKEN is required to start the server');
  }
  if (!config.TWILIO_FROM_NUMBER) {
    throw new ConfigError('TWILIO_FROM_NUMBER is required to start the server');
  }
  return {
    accountSid: config.TWILIO_ACCOUNT_SID,
    authToken: config.TWILIO_AUTH_TOKEN,
    fromNumber: config.TWILIO_FROM_NUMBER,
  };
}

export function createLlmGateway(config: ServerConfig): LlmGateway {
  if (config.LLM_PROVIDER === 'gemini') {
    if (config.GEMINI_API_KEY === undefined) {
      throw new ConfigError('GEMINI_API_KEY is required when LLM_PROVIDER=gemini');
    }
    return new GeminiProvider({
      apiKey: config.GEMINI_API_KEY,
      ...(config.LLM_MODEL !== undefined ? { defaultModel: config.LLM_MODEL } : {}),
    });
  }
  if (config.LLM_PROVIDER === 'openai') {
    if (config.OPENAI_API_KEY === undefined) {
      throw new ConfigError('OPENAI_API_KEY is required when LLM_PROVIDER=openai');
    }
    return new OpenAIProvider({
      apiKey: config.OPENAI_API_KEY,
      ...(config.OPENAI_BASE_URL !== undefined
        ? { baseUrl: config.OPENAI_BASE_URL }
        : {}),
      ...(config.LLM_MODEL !== undefined ? { defaultModel: config.LLM_MODEL } : {}),
    });
  }
  throw new ConfigError(
    'LLM_PROVIDER=mock is test-only; configure a live LLM provider before starting the server',
  );
}

export function createSttGateway(config: ServerConfig): SttGateway {
  if (config.STT_PROVIDER === 'deepgram') {
    if (config.STT_API_KEY === undefined) {
      throw new ConfigError('STT_API_KEY is required when STT_PROVIDER=deepgram');
    }
    return new DeepgramSttGateway({
      apiKey: config.STT_API_KEY,
      socketFactory: resolveGlobalSttSocketFactory(),
    });
  }
  throw new ConfigError(`Unsupported STT provider: ${config.STT_PROVIDER}`);
}

export function createTtsGateway(config: ServerConfig): TtsGateway {
  if (config.TTS_PROVIDER === 'deepgram') {
    if (config.TTS_API_KEY === undefined) {
      throw new ConfigError('TTS_API_KEY is required when TTS_PROVIDER=deepgram');
    }
    return new DeepgramTtsGateway({
      apiKey: config.TTS_API_KEY,
      fetch: resolveGlobalTtsFetch(),
    });
  }
  throw new ConfigError(`Unsupported TTS provider: ${config.TTS_PROVIDER}`);
}

function createDatabase(config: ServerConfig): DbClient {  if (config.DB_DIALECT === 'postgres') {
    if (config.DATABASE_URL === undefined) {
      throw new ConfigError('DATABASE_URL is required when DB_DIALECT=postgres');
    }
    return new PostgresClient(config.DATABASE_URL);
  }
  return new SqliteClient(config.SQLITE_PATH);
}

export async function createServerRuntime(config: ServerConfig): Promise<ServerRuntime> {
  const twilioConfig = requireTwilioConfig(config);
  const llm = createLlmGateway(config);
  const logger = createLogger(config.LOG_LEVEL);
  const clock = new SystemClock();
  const db = createDatabase(config);
  await runMigrations(db);

  const eventBus = new EventBus();
  const twilioSdkGateway = new TwilioClient({
    accountSid: twilioConfig.accountSid,
    authToken: twilioConfig.authToken,
    ...(config.TWILIO_API_KEY !== undefined
      ? { apiKeySid: config.TWILIO_API_KEY }
      : {}),
    ...(config.TWILIO_API_SECRET !== undefined
      ? { apiKeySecret: config.TWILIO_API_SECRET }
      : {}),
    ...(config.TWILIO_TWIML_APP_SID !== undefined
      ? { twimlAppSid: config.TWILIO_TWIML_APP_SID }
      : {}),
  });
  const twilioGateway: TwilioGateway = config.OUTBOUND_SMS_ENABLED
    ? twilioSdkGateway
    : new SmsSuppressedTwilioGateway(twilioSdkGateway, logger);
  const pluginRegistry = new PluginRegistry([
    new QuoteSwarmPlugin(),
    new SlotHuntPlugin(),
    new FreightSwarmPlugin(),
  ]);
  const goalCompiler = new GoalCompilerService(llm, pluginRegistry);
  const policyGate = new PolicyGateService({
    suppressionRepo: new SuppressionRepo(),
    clock,
    callingWindowStartHour: config.CALLING_WINDOW_START_HOUR,
    callingWindowEndHour: config.CALLING_WINDOW_END_HOUR,
    policyAllowlistNumbers: config.policyAllowlistNumbers,
  });
  const { coordinator, timerRepo } = createCoordinatorRuntime({
    db,
    clock,
    logger,
    eventBus,
    lockLeaseSec: config.LOCK_LEASE_SEC,
    maxCallAttempts: config.MAX_CALL_ATTEMPTS,
    retryBaseSec: config.RETRY_BASE_SEC,
    twilioGateway,
    publicBaseUrl: config.PUBLIC_BASE_URL,
    twilioFromNumber: twilioConfig.fromNumber,
    twilioNumberPool: config.twilioNumberPoolList,
    policyGate,
    pluginRegistry,
  });
  const signatureVerifier = createTwilioSignatureVerifier(twilioConfig.authToken);
  const ownerVoiceNotifier = new OwnerVoiceNotifier({
    db,
    clock,
    outboxRepo: new OutboxRepo(),
    userEndpointRepo: new UserEndpointRepo(),
    publicBaseUrl: config.PUBLIC_BASE_URL,
    twilioFromNumber: twilioConfig.fromNumber,
  });
  const shipperNotifier = new ShipperNotifier({
    db,
    idempotencyRepo: new IdempotencyRepo(),
    twilioGateway,
    clock,
    logger,
    fromNumber: twilioConfig.fromNumber,
  });
  eventBus.subscribeAll((event) => {
    if (event.type !== 'CAMPAIGN_COMPLETED') {
      return;
    }
    void Promise.all([
      coordinator.getCampaignSpec(event.campaign_id),
      coordinator.getBlackboard(event.campaign_id),
    ])
      .then(async ([spec, blackboard]) => {
        await pluginRegistry.get(spec.plugin_id)?.onCampaignCompleted?.(blackboard);
        await shipperNotifier.notifyOnCampaignCompleted(spec, blackboard);
      })
      .catch((error: unknown) => {
        logger.error(
          { err: error, campaign_id: event.campaign_id },
          'campaign_completion_hooks_failed',
        );
      });
    void ownerVoiceNotifier
      .notifyTerminal({
        campaignId: event.campaign_id,
        status: event.status,
        reason: event.reason,
      })
      .catch((error: unknown) => {
        logger.error(
          { err: error, campaign_id: event.campaign_id },
          'owner_terminal_notification_failed',
        );
      });
  });
  const actorRegistry = new ActorRegistry();
  const webhookIngestor = new WebhookIngestor({
    db,
    clock,
    idempotencyRepo: new IdempotencyRepo(),
    coordinator,
    logger,
    maxCallAttempts: config.MAX_CALL_ATTEMPTS,
    baseBackoffMs: config.RETRY_BASE_SEC * 1000,
    actorRegistry,
    twilioGateway,
    campaignRepo: new CampaignRepo(),
    ...(twilioConfig.fromNumber.length > 0
      ? { fromNumber: twilioConfig.fromNumber }
      : {}),
  });
  const conversationRelayWsUrl =
    `${config.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/v1/ws/conversation-relay`;
  const mediaStreamsWsUrl =
    `${config.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/v1/ws/media-streams`;
  const mediaStreamsConfigured = isMediaStreamsConfigured(config);
  const inboundRouter = new InboundRouter({
    db,
    clock,
    routingRepo: new RoutingRepo(),
    userEndpointRepo: new UserEndpointRepo(),
    driverRepo: new DriverRepo(),
    coordinator,
    webhookIngestor,
    conversationRelayWsUrl,
    mediaStreamsEnabled: mediaStreamsConfigured,
    mediaStreamsWsUrl,
    nearMissSmsApprovalEnabled: config.NEAR_MISS_SMS_APPROVAL_ENABLED,
    logger,
    ...(config.TWILIO_CONVERSATION_CONFIG_ID !== undefined
      ? { conversationConfigurationId: config.TWILIO_CONVERSATION_CONFIG_ID }
      : {}),
  });
  const hitlEscalator = new HitlEscalatorService({    clock,
    db,
    hitlRepo: new HitlRepo(),
    hitlDialRepo: new HitlDialRepo(),
    userEndpointRepo: new UserEndpointRepo(),
    timerRepo,
    twilio: twilioGateway,
    coordinator,
    logger,
    fromNumber: twilioConfig.fromNumber,
    twimlBaseUrl: config.PUBLIC_BASE_URL,
    statusCallbackUrl: `${config.PUBLIC_BASE_URL}/v1/webhooks/twilio/status`,
    ringTimeoutSec: config.HITL_RING_TIMEOUT_SEC,
  });
  const deskQueueRepo = new EscalationQueueRepo();
  const deskDispatcherRepo = new DispatcherRepo();
  const deskDriverRepo = new DriverRepo();
  const deskQueueService = new DeskQueueService({
    db,
    clock,
    queueRepo: deskQueueRepo,
    dispatcherRepo: deskDispatcherRepo,
    driverRepo: deskDriverRepo,
    logger,
  });
  const deskTimeoutRecovery = new DeskTimeoutRecovery({
    db,
    clock,
    queueRepo: deskQueueRepo,
    dispatcherRepo: deskDispatcherRepo,
    driverRepo: deskDriverRepo,
    userEndpointRepo: new UserEndpointRepo(),
    logger,
    dialer: {
      dial: async ({ itemId, endpoint }) => {
        const item = await db.transaction((tx) =>
          deskQueueRepo.findById(tx, itemId),
        );
        if (item === null || item.campaign_id === null) {
          return;
        }
        const spec = await coordinator.getCampaignSpec(item.campaign_id);
        const row = await checkpointRepo.findById(db, item.call_id);
        await hitlEscalator.escalate({
          campaignId: item.campaign_id,
          targetCallId: item.call_id,
          missingFactKeys: [item.reason],
          questionForUser: item.reason,
          conferenceSid: row?.conference_name ?? '',
          businessCallSid: row?.twilio_call_sid ?? '',
          userEndpoint: endpoint.address,
          allowHoldAndCallUser: true,
          smsFallback: spec.hitl_policy.sms_fallback,
          warmTransfer: spec.plugin_id === 'freight-swarm',
          driverName: row?.target_name ?? 'the driver',
          ...(item.load_id !== null ? { loadId: item.load_id } : {}),
        });
      },
    },
  });
  const deskLifecycle: HandoffDeskLifecycle = {
    handleTimeoutForCall: (callId) =>
      deskTimeoutRecovery.handleTimeoutForCall(callId),
    handleAnsweredForCall: async (callId) => {
      const item = await deskQueueService.findOpenByCallId(callId);
      if (item !== null) {
        await deskQueueService.closeItem(item.id);
      }
    },
  };
  const dispatcherHandoff = new DispatcherHandoff({
    clock,
    db,
    handoffRepo: new DispatcherHandoffRepo(),
    twilio: twilioGateway,
    coordinator,
    logger,
    mode: config.HANDOFF_MODE,
    staleAfterSec: config.HANDOFF_STALE_AFTER_SEC,
    deskLifecycle,
    ...(config.TWILIO_SIP_ORIGINATION_URI !== undefined
      ? { sipOriginationUri: config.TWILIO_SIP_ORIGINATION_URI }
      : {}),
    ...(config.TWILIO_ACCOUNT_SID !== undefined
      ? { accountSid: config.TWILIO_ACCOUNT_SID }
      : {}),
    ...(config.TWILIO_STUDIO_HANDOFF_FLOW_SID !== undefined
      ? { studioFlowSid: config.TWILIO_STUDIO_HANDOFF_FLOW_SID }
      : {}),
    ...(config.TWILIO_VOICE_PUBLIC_DOMAIN !== undefined
      ? { tacVoiceDomain: config.TWILIO_VOICE_PUBLIC_DOMAIN }
      : {}),
  });
  const checkpointRepo = new CheckpointRepo();
  const rehydrationSource: RelayRehydrationSource = {
    getCheckpoint: async (targetCallId) => {
      const row = await checkpointRepo.findById(db, targetCallId);
      return row !== null
        ? CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json))
        : undefined;
    },
    getCampaignSpec: (campaignId) => coordinator.getCampaignSpec(campaignId),
    getBlackboard: (campaignId) => coordinator.getBlackboard(campaignId),
  };
  const coordinatorPort: CoordinatorPort = {
    reportFact: async (input) => ({
      blackboard: await coordinator.reportFact({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        facts: { [input.factKey]: input.factValue },
        confidence: input.confidence,
        ...(input.caveat !== undefined ? { caveats: [input.caveat] } : {}),
      }),
    }),
    requestCommitLock: (input) =>
      coordinator.requestCommitLock({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        expectedBlackboardVersion: input.blackboardVersion,
      }),
    confirmCommit: async (input) => {
      try {
        const blackboard = await coordinator.confirmCommit({
          campaignId: input.campaignId,
          targetCallId: input.targetCallId,
          leaseToken: input.leaseToken,
          ...(input.confirmationCode !== undefined
            ? { confirmationRef: input.confirmationCode }
            : {}),
        });
        return { confirmed: true, blackboard };
      } catch (error: unknown) {
        logger.warn(
          { err: error, campaign_id: input.campaignId, target_call_id: input.targetCallId },
          'confirm_commit_failed',
        );
        return { confirmed: false, blackboard: await coordinator.getBlackboard(input.campaignId) };
      }
    },
    renewCommitLock: (input) =>
      coordinator.renewCommitLock({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        leaseToken: input.leaseToken,
      }),
    releaseCommitLock: (input) =>
      coordinator.releaseCommitLock({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        leaseToken: input.leaseToken,
        reason: input.reason,
        ...(input.updatedFacts !== undefined
          ? { updatedFacts: input.updatedFacts }
          : {}),
      }),
    enterRemoteHold: async (input) => ({
      blackboard: await coordinator.enterRemoteHold(input),
    }),
    resumeRemoteHold: async (input) => ({
      blackboard: await coordinator.resumeRemoteHold(
        input.campaignId,
        input.targetCallId,
      ),
    }),
    escalateToUser: async (input) => {
      const spec = await coordinator.getCampaignSpec(input.campaignId);
      const row = await checkpointRepo.findById(db, input.targetCallId);
      const checkpoint = row === null
        ? undefined
        : CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json));
      const target = spec.targets.find((item) => item.id === checkpoint?.target_id)
        ?? spec.targets[0];
      const loadId = target?.metadata?.['load_id'];
      const nowIso = clock.now().toISOString();
      const { resolution: deskResolution, driverId } = await db.transaction(
        async (tx) => {
          const driver = checkpoint?.target_phone
            ? await resolveDriverIdentity(tx, deskDriverRepo, checkpoint.target_phone)
            : undefined;
          const lane = driver?.profile.lane;
          const resolution = await resolveOnShiftDispatcher(
            tx,
            {
              dispatcherRepo: deskDispatcherRepo,
              userEndpointRepo: new UserEndpointRepo(),
            },
            { ...(lane !== null && lane !== undefined ? { lane } : {}), nowIso },
          );
          return { resolution, driverId: driver?.profile.id ?? null };
        },
      );
      const queueItemId = `q_${input.campaignId}_${input.targetCallId}`;
      await deskQueueService.admit({
        id: queueItemId,
        callId: input.targetCallId,
        campaignId: input.campaignId,
        loadId: typeof loadId === 'string' ? loadId : null,
        driverId,
        reason: input.reason,
        summary: input.reason,
      });
      const deskEndpoint =
        deskResolution.kind === 'DISPATCHER' ? deskResolution.endpoint : null;
      let dispatcherReady = false;
      if (deskResolution.kind === 'DISPATCHER') {
        try {
          await deskQueueService.takeItem(
            queueItemId,
            deskResolution.dispatcher.id,
          );
          dispatcherReady = true;
        } catch (err: unknown) {
          logger.warn(
            { event: 'desk_take_contended', item_id: queueItemId, err },
            'Dispatcher was busy when the escalation dialed',
          );
        }
      }
      if (deskResolution.kind === 'DISPATCHER' && !dispatcherReady) {
        return 'BUSY_SMS_FALLBACK';
      }
      const userEndpoint = deskEndpoint?.address ?? null;
      if (spec.plugin_id === 'freight-swarm' && deskEndpoint !== null) {
        const handoff = await dispatcherHandoff.attempt({
          campaignId: input.campaignId,
          targetCallId: input.targetCallId,
          businessCallSid: row?.twilio_call_sid ?? '',
          blackboard: await coordinator.getBlackboard(input.campaignId),
          escalationReason: input.reason,
          ...(typeof loadId === 'string' ? { loadId } : {}),
          dispatcherEndpoint: deskEndpoint.address,
          dispatcherEndpointKind: deskEndpoint.kind,
        });
        if (handoff.attempted) {
          return 'DIALING';
        }
      }
      const result = await hitlEscalator.escalate({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        missingFactKeys: [...input.missingFactKeys],
        questionForUser: input.reason,
        conferenceSid: row?.conference_name ?? '',
        businessCallSid: row?.twilio_call_sid ?? '',
        userEndpoint,
        allowHoldAndCallUser: userEndpoint !== null,
        smsFallback: spec.hitl_policy.sms_fallback,
        warmTransfer: spec.plugin_id === 'freight-swarm',
        driverName: row?.target_name ?? 'the driver',
        ...(typeof loadId === 'string' ? { loadId } : {}),
      });
      if (deskResolution.kind === 'NONE') {
        return 'PAGED_NO_DISPATCHER';
      }
      return result.status === 'DIALING_USER' ? 'DIALING' : 'BUSY_SMS_FALLBACK';
    },
    holdForTransfer: async (input) => {
      await hitlEscalator.holdWaitingLegForTransfer(
        input.campaignId,
        input.targetCallId,
      );
    },
    scheduleCallback: async (input) => {
      await coordinator.scheduleCallback({
        campaignId: input.campaignId,
        targetCallId: input.targetCallId,
        fireAtIso: input.fireAt,
        resumeAnchor: {
          turn_index: 0,
          summary: input.reason,
          captured_at: clock.now().toISOString(),
        },
        reason: input.reason,
      });
    },
    endCall: async (input) => {
      await coordinator.endCall(input);
    },
  };

  const voiceLaunchService = new VoiceLaunchService({
    db,
    inboxRepo: new CommandInboxRepo(),
    outboxRepo: new OutboxRepo(),
    clock,
    onLaunchConfirmed: async (spec) => {
      const ownerEndpoint = await db.transaction((tx) =>
        new UserEndpointRepo().findPrimaryByUserKey(tx, OWNER_USER_KEY),
      );
      const pin =
        ownerEndpoint !== null ? generateCampaignPin() : undefined;
      const pinHash =
        pin !== undefined
          ? campaignPinDigest(spec.campaign_id, pin)
          : undefined;
      await coordinator.createCampaign(
        spec,
        `voice-launch:${spec.campaign_id}`,
        spec,
        pinHash,
      );
      return pin !== undefined ? { pin } : {};
    },
  });

  const timerScheduler = new TimerScheduler({
    db,
    clock,
    timerRepo,
    coordinator,
    hitlEscalator,
    logger,
    onCallbackDue: async (timer) => {
      if (timer.target_call_id === null) {
        throw new Error(`CALLBACK_DUE timer ${timer.timer_id} has no target_call_id`);
      }
      await coordinator.dialScheduledCallback(timer.campaign_id, timer.target_call_id);
    },
    onHitlRingTimeout: async (timer) => {
      if (timer.target_call_id !== null) {
        await deskTimeoutRecovery.handleTimeoutForCall(timer.target_call_id);
      }
    },
  });
  const outboxDispatcher = new OutboxDispatcher({
    db,
    outboxRepo: new OutboxRepo(),
    clock,
    twilioGateway,
    generateToken: () => randomUUID(),
    reconcileProviderOutcome: async (row) => {
      const checkpoint =
        row.target_call_id === null
          ? null
          : await checkpointRepo.findById(db, row.target_call_id);
      if (checkpoint?.twilio_call_sid) {
        return {
          status: 'DISPATCHED',
          providerRef: checkpoint.twilio_call_sid,
          errorMessage: null,
        };
      }
      return { status: 'UNCERTAIN', providerRef: null, errorMessage: null };
    },
    onUnresolvedEffect: (row) => {
      logger.error(
        {
          effect_id: row.effect_id,
          campaign_id: row.campaign_id,
          effect_type: row.effect_type,
        },
        'outbox_effect_unresolved',
      );
    },
  });
  let dispatching = false;
  const outboxInterval = setInterval(() => {
    if (dispatching) {
      return;
    }
    dispatching = true;
    void outboxDispatcher
      .dispatchPending()
      .catch((error: unknown) => {
        logger.error({ err: error }, 'outbox_dispatch_failed');
      })
      .finally(() => {
        dispatching = false;
      });
  }, 1000);
  outboxInterval.unref();
  const actorTickInterval = setInterval(() => {
    for (const actor of actorRegistry.listActors()) {
      actor.tickTimers();
    }
  }, 1000);
  actorTickInterval.unref();
  const handoffReaperInterval = setInterval(() => {
    void dispatcherHandoff
      .reapStaleAttempts()
      .then((reaped) => {
        if (reaped > 0) {
          logger.warn(
            { event: 'handoff_attempts_reaped', count: reaped },
            'Marked stale dispatcher handoffs for recovery',
          );
        }
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, 'handoff_reaper_failed');
      });
  }, 60_000);
  handoffReaperInterval.unref();

  const deskThreadRelay: DeskReplyRelay = {
    relay: async (input) => {
      if (!config.OUTBOUND_SMS_ENABLED || twilioConfig.fromNumber.length === 0) {
        return 'NOT_CONFIGURED';
      }
      if (input.driverId === null) {
        return 'NO_DRIVER';
      }
      const driver = await db.transaction((tx) =>
        new DriverRepo().findById(tx, input.driverId ?? ''),
      );
      if (driver === null) {
        return 'NO_DRIVER';
      }
      try {
        await twilioGateway.sendSms({
          to: driver.phone_e164,
          from: twilioConfig.fromNumber,
          body: input.body,
        });
        return 'DELIVERED';
      } catch (err: unknown) {
        logger.warn(
          { event: 'desk_reply_sms_failed', item_id: input.queueItemId, err },
          'Desk reply SMS failed',
        );
        return 'FAILED';
      }
    },
  };

  const app = await buildApp({
    config,
    clock,
    db,
    logger,
    coordinator,
    goalCompiler,
    policyGate,
    deskThreadRelay,
    webhookIngestor,
    inboundRouter,
    twilioGateway,
    signatureVerifier,
    eventBus,
    actorRegistry,
    coordinatorPort,
    rehydrationSource,
    llm,
    hitlEscalator,
    dispatcherHandoff,
    voiceLaunchService,
    ...(mediaStreamsConfigured
      ? {
          sttGateway: createSttGateway(config),
          ttsGateway: createTtsGateway(config),
          vadMinSpeechMs: config.VAD_MIN_SPEECH_MS,
          vadEndSilenceMs: config.VAD_END_SILENCE_MS,
        }
      : {}),
    createInboundTriagePort: (params) =>
      new InboundTriageService({
        db,
        clock,
        callerNumber: params.callerNumber,
        twilioNumber: params.twilioNumber,
        routingRepo: new RoutingRepo(),
        userEndpointRepo: new UserEndpointRepo(),
        driverRepo: new DriverRepo(),
        campaignRepo: new CampaignRepo(),
        hitlRepo: new HitlRepo(),
        callbackRecovery: new CallbackRecovery({
          db,
          clock,
          campaignRepo: new CampaignRepo(),
          checkpointRepo,
          routingRepo: new RoutingRepo(),
        }),
        coordinator,
        hitlEscalator,
        goalCompiler,
        policyGate,
        voiceLaunch: voiceLaunchService,
        publicBaseUrl: config.PUBLIC_BASE_URL,
        defaultPluginId: 'quote-swarm',
      }),
    createCounterpartyActor: (binding, session) => {
      return new CallActor({
        campaignId: binding.checkpoint.campaign_id,
        targetCallId: binding.checkpoint.target_call_id,
        targetName: binding.checkpoint.target_name,
        goal: binding.goal,
        hardConstraints: [...binding.hardConstraints],
        disclosureText:
          'Hello, this is an automated assistant calling on behalf of a user.',
        sttHints: [...binding.sttHints],
        initialBlackboard: binding.blackboard,
        clock,
        llm,
        logger,
        coordinator: coordinatorPort,
        session,
        eventBus,
        enableFreightExceptionGate: binding.pluginId === 'freight-swarm',
        ...(binding.milestone !== undefined ? { milestone: binding.milestone } : {}),
      });
    },
  });

  app.addHook('onClose', async () => {
    clearInterval(outboxInterval);
    clearInterval(actorTickInterval);
  });

  return { app, db, logger, timerScheduler };
}
