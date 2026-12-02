import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ServerConfig } from './config.js';
import type { Clock } from './infra/clock.js';
import type { DbClient } from './infra/db/client.js';
import { SwarmEngineError } from './infra/errors.js';
import type { Logger } from './infra/logger.js';
import type { TwilioSignatureVerifier } from './infra/twilio/signature.js';
import type { TwilioGateway } from './infra/twilio/twilio-gateway.js';
import type { InboundRouter } from './modules/channel-router/inbound-router.js';
import type { WebhookIngestor } from './modules/channel-router/webhook-ingestor.js';
import type { EventBus } from './modules/coordinator/event-bus.js';
import type { SwarmCoordinator } from './modules/coordinator/swarm-coordinator.js';
import type { GoalCompilerService } from './modules/goal-compiler/goal-compiler.service.js';
import type { PolicyGateService } from './modules/policy-gate/policy-gate.service.js';
import { WsTicketStore } from './api/auth.js';
import { registerBrowserTokenRoutes } from './api/http/browser-token.routes.js';
import { registerHealthRoutes } from './api/http/health.routes.js';
import { registerSwarmsRoutes } from './api/http/swarms.routes.js';
import { registerTwilioWebhookRoutes } from './api/http/twilio-webhooks.routes.js';
import { registerSwarmEventsWs } from './api/ws/swarm-events.ws.js';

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
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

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
  });
  registerTwilioWebhookRoutes(app, {
    publicBaseUrl: options.config.PUBLIC_BASE_URL,
    signatureVerifier: options.signatureVerifier,
    webhookIngestor: options.webhookIngestor,
    inboundRouter: options.inboundRouter,
  });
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

  return app;
}
