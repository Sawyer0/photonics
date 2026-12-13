import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { isMediaStreamsConfigured, type ServerConfig } from './config.js';
import type { Clock } from './infra/clock.js';
import type { DbClient } from './infra/db/client.js';
import { SwarmEngineError } from './infra/errors.js';
import type { LlmGateway } from './infra/llm/llm-gateway.js';
import type { Logger } from './infra/logger.js';
import type { SttGateway } from './infra/stt/stt-gateway.js';
import type { TtsGateway } from './infra/tts/tts-gateway.js';
import type { TwilioSignatureVerifier } from './infra/twilio/signature.js';
import type { TwilioGateway } from './infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from './modules/call-actor/actor-registry.js';
import type { CoordinatorPort } from './modules/call-actor/tool-executor.js';
import type { InboundRouter } from './modules/channel-router/inbound-router.js';
import type { WebhookIngestor } from './modules/channel-router/webhook-ingestor.js';
import type { EventBus } from './modules/coordinator/event-bus.js';
import type { SwarmCoordinator } from './modules/coordinator/swarm-coordinator.js';
import type { GoalCompilerService } from './modules/goal-compiler/goal-compiler.service.js';
import type { DispatcherHandoff } from './modules/hitl-escalator/dispatcher-handoff.js';
import type { HitlEscalatorService } from './modules/hitl-escalator/hitl-escalator.service.js';
import type { PolicyGateService } from './modules/policy-gate/policy-gate.service.js';
import { WsTicketStore } from './api/auth.js';
import { registerBrowserTokenRoutes } from './api/http/browser-token.routes.js';
import { registerHealthRoutes } from './api/http/health.routes.js';
import { registerSwarmsRoutes } from './api/http/swarms.routes.js';
import { UserEndpointRepo } from './infra/db/repositories/user-endpoint.repo.js';
import { registerTwilioWebhookRoutes } from './api/http/twilio-webhooks.routes.js';
import { registerVoiceLaunchRoutes } from './api/http/voice-launch.routes.js';
import { registerUserEndpointRoutes } from './api/http/user-endpoint.routes.js';
import { registerDeskRoutes } from './api/http/desk.routes.js';
import { registerDeskRosterRoutes } from './api/http/desk-roster.routes.js';
import { DeskMessageRepo } from './infra/db/repositories/desk-message.repo.js';
import { EscalationQueueRepo } from './infra/db/repositories/escalation-queue.repo.js';
import { DeskThreadService, type DeskReplyRelay } from './modules/dispatcher-desk/desk-thread.service.js';
import { DeskQueueService } from './modules/dispatcher-desk/desk-queue.service.js';
import { DeskShiftService } from './modules/dispatcher-desk/desk-shift.service.js';
import { DispatcherRepo } from './infra/db/repositories/dispatcher.repo.js';
import { DriverRepo } from './infra/db/repositories/driver.repo.js';
import { registerSimDriverRoutes } from './api/sim-driver.routes.js';
import {
  attachConversationRelayWs,
  buildWssBaseUrl,
  type RelayRehydrationSource,
} from './api/ws/conversation-relay.ws.js';
import { attachMediaStreamsWs } from './api/ws/media-streams.ws.js';
import { registerSwarmEventsWs } from './api/ws/swarm-events.ws.js';
import type {
  CounterpartyActorFactory,
  InboundTriagePort,
} from './modules/call-actor/inbound-triage-port.js';
import type { VoiceLaunchService } from './modules/coordinator/voice-launch.js';

export interface BuildAppOptions {
  readonly config: ServerConfig;
  readonly clock: Clock;
  readonly db: DbClient;
  readonly logger: Logger;
  readonly coordinator: SwarmCoordinator;
  readonly goalCompiler: GoalCompilerService;
  readonly policyGate: PolicyGateService;
  readonly webhookIngestor: WebhookIngestor;
  readonly inboundRouter: InboundRouter;
  readonly twilioGateway: TwilioGateway;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly eventBus: EventBus;
  readonly actorRegistry?: ActorRegistry;
  readonly coordinatorPort?: CoordinatorPort;
  readonly rehydrationSource?: RelayRehydrationSource;
  readonly llm?: LlmGateway;
  readonly hitlEscalator?: HitlEscalatorService;
  readonly dispatcherHandoff?: DispatcherHandoff;
  readonly deskThreadRelay?: DeskReplyRelay;
  readonly disclosureText?: string;
  readonly createInboundTriagePort?: (params: {
    readonly callerNumber: string;
    readonly twilioNumber: string;
    readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  }) => InboundTriagePort;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
  readonly voiceLaunchService?: VoiceLaunchService;
  readonly sttGateway?: SttGateway;
  readonly ttsGateway?: TtsGateway;
  readonly vadMinSpeechMs?: number;
  readonly vadEndSilenceMs?: number;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const mediaStreamsConfigured = isMediaStreamsConfigured(options.config);
  const conversationRelayWsUrl =
    `${options.config.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/v1/ws/conversation-relay`;

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'OPTIONS'],
  });

  await app.register(websocket);

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      const params = new URLSearchParams(typeof body === 'string' ? body : '');
      const result: Record<string, string> = {};
      for (const [key, value] of params.entries()) {
        result[key] = value;
      }
      done(null, result);
    },
  );

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request payload',
          details: err.issues,
        },
      });
    }
    if (err instanceof SwarmEngineError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
    }
    options.logger.error({ err }, 'unhandled_http_error');
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  });

  const wsTicketStore = new WsTicketStore({ clock: options.clock });

  registerHealthRoutes(app, { db: options.db });
  registerUserEndpointRoutes(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    db: options.db,
    clock: options.clock,
    userEndpointRepo: new UserEndpointRepo(),
  });
  const deskQueueRepo = new EscalationQueueRepo();
  const deskDispatcherRepo = new DispatcherRepo();
  const deskDriverRepo = new DriverRepo();
  registerDeskRoutes(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    db: options.db,
    clock: options.clock,
    threadService: new DeskThreadService({
      db: options.db,
      clock: options.clock,
      queueRepo: deskQueueRepo,
      messageRepo: new DeskMessageRepo(),
      logger: options.logger,
      ...(options.deskThreadRelay !== undefined
        ? { relay: options.deskThreadRelay }
        : {}),
    }),
    queueService: new DeskQueueService({
      db: options.db,
      clock: options.clock,
      queueRepo: deskQueueRepo,
      dispatcherRepo: deskDispatcherRepo,
      driverRepo: deskDriverRepo,
      logger: options.logger,
    }),
    dispatcherRepo: deskDispatcherRepo,
    queueRepo: deskQueueRepo,
    scheduleCallback: {
      schedule: async (input) => {
        await options.coordinator.scheduleCallback({
          campaignId: input.campaignId,
          targetCallId: input.targetCallId,
          fireAtIso: input.fireAtIso,
          resumeAnchor: {
            turn_index: 0,
            summary: input.reason,
            captured_at: options.clock.now().toISOString(),
          },
          reason: input.reason,
        });
      },
    },
  });
  registerDeskRosterRoutes(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    db: options.db,
    clock: options.clock,
    dispatcherRepo: deskDispatcherRepo,
    driverRepo: deskDriverRepo,
    shiftService: new DeskShiftService({
      db: options.db,
      clock: options.clock,
      dispatcherRepo: deskDispatcherRepo,
      queueRepo: deskQueueRepo,
      userEndpointRepo: new UserEndpointRepo(),
      logger: options.logger,
    }),
  });
  registerSwarmsRoutes(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    db: options.db,
    coordinator: options.coordinator,
    goalCompiler: options.goalCompiler,
    policyGate: options.policyGate,
    wsTicketStore,
    twilioGateway: options.twilioGateway,
    twilioFromNumber: options.config.TWILIO_FROM_NUMBER,
    publicBaseUrl: options.config.PUBLIC_BASE_URL,
    userEndpointRepo: new UserEndpointRepo(),
    ...(options.hitlEscalator !== undefined
      ? { hitlEscalator: options.hitlEscalator }
      : {}),
  });
  registerTwilioWebhookRoutes(app, {
    publicBaseUrl: options.config.PUBLIC_BASE_URL,
    signatureVerifier: options.signatureVerifier,
    webhookIngestor: options.webhookIngestor,
    inboundRouter: options.inboundRouter,
    mediaStreamsEnabled: mediaStreamsConfigured,
    mediaStreamsWsUrl:
      `${options.config.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/v1/ws/media-streams`,
    ...(options.actorRegistry !== undefined ? { actorRegistry: options.actorRegistry } : {}),
    ...(options.hitlEscalator !== undefined ? { hitlEscalator: options.hitlEscalator } : {}),
    ...(options.dispatcherHandoff !== undefined
      ? { dispatcherHandoff: options.dispatcherHandoff }
      : {}),
    coordinator: options.coordinator,
    logger: options.logger,
    ...(options.config.CONFERENCE_HOLD_MUSIC_URL !== undefined
      ? { freightHoldMusicUrl: options.config.CONFERENCE_HOLD_MUSIC_URL }
      : {}),
    ...(options.config.TWILIO_CONVERSATION_CONFIG_ID !== undefined
      ? { twilioConversationConfigId: options.config.TWILIO_CONVERSATION_CONFIG_ID }
      : {}),
  });
  if (options.voiceLaunchService !== undefined) {
    registerVoiceLaunchRoutes(app, {
      publicBaseUrl: options.config.PUBLIC_BASE_URL,
      signatureVerifier: options.signatureVerifier,
      voiceLaunchService: options.voiceLaunchService,
    });
  }
  registerBrowserTokenRoutes(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    twilioAccountSid: options.config.TWILIO_ACCOUNT_SID,
    twilioApiKey: options.config.TWILIO_API_KEY,
    twilioApiSecret: options.config.TWILIO_API_SECRET,
    twilioTwimlAppSid: options.config.TWILIO_TWIML_APP_SID,
  });
  registerSwarmEventsWs(app, {
    swarmApiKey: options.config.SWARM_API_KEY,
    wsTicketStore,
    eventBus: options.eventBus,
  });
  if (options.config.DEMO_SIMULATOR_ENABLED) {
    registerSimDriverRoutes(app, {
      publicBaseUrl: options.config.PUBLIC_BASE_URL,
      signatureVerifier: options.signatureVerifier,
      logger: options.logger,
    });
  }

  if (
    options.actorRegistry !== undefined &&
    options.coordinatorPort !== undefined &&
    options.rehydrationSource !== undefined &&
    options.llm !== undefined
  ) {
    attachConversationRelayWs({
      wss: app.websocketServer,
      publicBaseUrl: options.config.PUBLIC_BASE_URL,
      signatureVerifier: options.signatureVerifier,
      actorRegistry: options.actorRegistry,
      rehydrationSource: options.rehydrationSource,
      clock: options.clock,
      llm: options.llm,
      coordinator: options.coordinatorPort,
      disclosureText:
        options.disclosureText ??
        'Hello, this is an automated assistant calling on behalf of a user.',
      logger: options.logger,
      eventBus: options.eventBus,
      ...(options.createInboundTriagePort !== undefined
        ? { createInboundTriagePort: options.createInboundTriagePort }
        : {}),
      ...(options.createCounterpartyActor !== undefined
        ? { createCounterpartyActor: options.createCounterpartyActor }
        : {}),
    });
    app.get('/v1/ws/conversation-relay', { websocket: true }, (socket, req) => {
      const rawSig = req.headers['x-twilio-signature'];
      const signature = typeof rawSig === 'string' ? rawSig : undefined;
      const requestUrl = req.url ?? '/';
      const signedBaseUrl = buildWssBaseUrl(options.config.PUBLIC_BASE_URL);
      const valid =
        signedBaseUrl !== undefined &&
        options.signatureVerifier.verify({
          publicBaseUrl: signedBaseUrl,
          requestUrl,
          params: {},
          signature,
        });
      if (!valid) {
        socket.close(1008, 'Forbidden');
        return;
      }
      app.websocketServer.emit('connection', socket, req.raw);
    });
  }

  if (
    mediaStreamsConfigured &&
    options.actorRegistry !== undefined &&
    options.coordinatorPort !== undefined &&
    options.rehydrationSource !== undefined &&
    options.llm !== undefined &&
    options.sttGateway !== undefined &&
    options.ttsGateway !== undefined
  ) {
    attachMediaStreamsWs({
      wss: app.websocketServer,
      publicBaseUrl: options.config.PUBLIC_BASE_URL,
      signatureVerifier: options.signatureVerifier,
      actorRegistry: options.actorRegistry,
      rehydrationSource: options.rehydrationSource,
      clock: options.clock,
      llm: options.llm,
      coordinator: options.coordinatorPort,
      disclosureText:
        options.disclosureText ??
        'Hello, this is an automated assistant calling on behalf of a user.',
      logger: options.logger,
      stt: options.sttGateway,
      tts: options.ttsGateway,
      vadMinSpeechMs: options.vadMinSpeechMs ?? 250,
      vadEndSilenceMs: options.vadEndSilenceMs ?? 700,
      eventBus: options.eventBus,
      ...(options.createInboundTriagePort !== undefined
        ? { createInboundTriagePort: options.createInboundTriagePort }
        : {}),
      ...(options.createCounterpartyActor !== undefined
        ? { createCounterpartyActor: options.createCounterpartyActor }
        : {}),
      twilioGateway: options.twilioGateway,
      conversationRelayWsUrl,
    });
    app.get('/v1/ws/media-streams', { websocket: true }, (socket, req) => {
      const rawSig = req.headers['x-twilio-signature'];
      const signature = typeof rawSig === 'string' ? rawSig : undefined;
      const requestUrl = req.url ?? '/';
      const signedBaseUrl = buildWssBaseUrl(options.config.PUBLIC_BASE_URL);
      const valid =
        signedBaseUrl !== undefined &&
        options.signatureVerifier.verify({
          publicBaseUrl: signedBaseUrl,
          requestUrl,
          params: {},
          signature,
        });
      if (!valid) {
        socket.close(1008, 'Forbidden');
        return;
      }
      app.websocketServer.emit('connection', socket, req.raw);
    });
  }

  return app;
}
