import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import {
  OWNER_USER_KEY,
  UserEndpointRepo,
} from '../../src/infra/db/repositories/user-endpoint.repo.js';
import { DriverRepo } from '../../src/infra/db/repositories/driver.repo.js';
import type { DbClient } from '../../src/infra/db/client.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { createTwilioSignatureVerifier } from '../../src/infra/twilio/signature.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import { GoalCompilerService } from '../../src/modules/goal-compiler/goal-compiler.service.js';
import { HitlEscalatorService } from '../../src/modules/hitl-escalator/hitl-escalator.service.js';
import { HitlDialRepo } from '../../src/infra/db/repositories/hitl-dial.repo.js';
import { HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import { TimerRepo } from '../../src/infra/db/repositories/timer.repo.js';
import { PluginRegistry } from '../../src/modules/plugins/plugin-registry.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';
import type { VoiceLaunchService } from '../../src/modules/coordinator/voice-launch.js';
import { createTestHarness } from './test-harness.js';

export const TEST_API_KEY = 'test-swarm-api-key-12345';

export interface HttpApiTestServer {
  readonly app: FastifyInstance;
  readonly harness: Awaited<ReturnType<typeof createTestHarness>>;
  readonly port: number;
  readonly hitlEscalator?: HitlEscalatorService;
  close(): Promise<void>;
}

export async function setupServer(options: {
  readonly voiceLaunchService?: VoiceLaunchService;
  readonly env?: Readonly<Record<string, string>>;
  readonly withHitlEscalator?: boolean;
} = {}): Promise<HttpApiTestServer> {
  const harness = await createTestHarness();
  const config = loadConfig({
    SWARM_API_KEY: TEST_API_KEY,
    PORT: '3001',
    LOG_LEVEL: 'silent',
    DB_DIALECT: 'sqlite',
    SQLITE_PATH: ':memory:',
    PUBLIC_BASE_URL: 'https://example.ngrok.io',
    TWILIO_AUTH_TOKEN: 'test-twilio-auth-token',
    TWILIO_FROM_NUMBER: '+15550000001',
    LLM_PROVIDER: 'mock',
    DESK_API_AUTH_DISABLED: 'true',
    ...(options.env ?? {}),
  });

  const pluginRegistry = new PluginRegistry();
  pluginRegistry.register({
    id: 'appointment_booking',
    name: 'Appointment Booking',
    description: 'Book an appointment.',
    compileGoal: () => ({ hard_constraints: [], ranking_rules: [] }),
    evaluateCandidate: () => ({ eligible: true, score: 1, summary: '', failed_constraints: [] }),
    selectBestCandidate: (_spec, candidates) => candidates[0] ?? null,
  });
  pluginRegistry.register({
    id: 'freight-swarm',
    name: 'Freight Swarm',
    description: 'Freight check-in.',
    compileGoal: () => ({ hard_constraints: [], ranking_rules: [] }),
    evaluateCandidate: () => ({ eligible: true, score: 1, summary: '', failed_constraints: [] }),
    selectBestCandidate: (_spec, candidates) => candidates[0] ?? null,
  });
  const goalCompiler = new GoalCompilerService(harness.llm, pluginRegistry);
  const policyGate = new PolicyGateService({
    suppressionRepo: new SuppressionRepo(),
    clock: harness.clock,
    callingWindowStartHour: 0,
    callingWindowEndHour: 24,
  });
  const webhookIngestor = new WebhookIngestor({
    db: harness.db,
    clock: harness.clock,
    idempotencyRepo: new IdempotencyRepo(),
    coordinator: harness.coordinator,
    logger: harness.logger,
  });
  const inboundRouter = new InboundRouter({
    db: harness.db,
    clock: harness.clock,
    routingRepo: new RoutingRepo(),
    driverRepo: new DriverRepo(),
    coordinator: harness.coordinator,
    webhookIngestor,
    conversationRelayWsUrl: 'wss://example.ngrok.io/v1/twilio/conversation-relay',
    nearMissSmsApprovalEnabled: false,
    logger: harness.logger,
  });
  const signatureVerifier = createTwilioSignatureVerifier('test-twilio-auth-token');
  const hitlEscalator = options.withHitlEscalator === true
    ? new HitlEscalatorService({
        clock: harness.clock,
        db: harness.db,
        hitlRepo: new HitlRepo(),
        hitlDialRepo: new HitlDialRepo(),
        timerRepo: new TimerRepo(),
        twilio: harness.twilio,
        coordinator: harness.coordinator,
        logger: harness.logger,
        fromNumber: '+15550000001',
        twimlBaseUrl: 'https://example.ngrok.io',
        statusCallbackUrl: 'https://example.ngrok.io/v1/webhooks/twilio/status',
      })
    : undefined;

  const { DeskQueueService } = await import('../../src/modules/dispatcher-desk/desk-queue.service.js');
  const { DeskThreadService } = await import('../../src/modules/dispatcher-desk/desk-thread.service.js');
  const { DeskJoinService } = await import('../../src/modules/dispatcher-desk/desk-join.service.js');
  const { CheckinRoundService } = await import('../../src/modules/dispatcher-desk/checkin-round.service.js');
  const { DispatcherRepo: DeskDispatcherRepoCtor } = await import('../../src/infra/db/repositories/dispatcher.repo.js');
  const { EscalationQueueRepo } = await import('../../src/infra/db/repositories/escalation-queue.repo.js');
  const { DeskMessageRepo } = await import('../../src/infra/db/repositories/desk-message.repo.js');
  const { CheckinRoundRepo } = await import('../../src/infra/db/repositories/checkin-round.repo.js');
  const { CheckpointRepo } = await import('../../src/infra/db/repositories/checkpoint.repo.js');
  const { ActorRegistry } = await import('../../src/modules/call-actor/actor-registry.js');
  const deskDispatcherRepo = new DeskDispatcherRepoCtor();
  const deskDriverRepo = new DriverRepo();
  const deskQueueRepo = new EscalationQueueRepo();
  const deskQueueService = new DeskQueueService({ db: harness.db, clock: harness.clock, queueRepo: deskQueueRepo, dispatcherRepo: deskDispatcherRepo, driverRepo: deskDriverRepo, logger: harness.logger });
  const deskThreadService = new DeskThreadService({ db: harness.db, clock: harness.clock, queueRepo: deskQueueRepo, messageRepo: new DeskMessageRepo(), logger: harness.logger });
  const deskJoinService = new DeskJoinService({ db: harness.db, clock: harness.clock, logger: harness.logger, queueService: deskQueueService, threadService: deskThreadService, queueRepo: deskQueueRepo, dispatcherRepo: deskDispatcherRepo, checkpointRepo: new CheckpointRepo(), actorRegistry: new ActorRegistry(), twilioGateway: harness.twilio });
  const checkinRoundService = new CheckinRoundService({ db: harness.db, clock: harness.clock, roundRepo: new CheckinRoundRepo(), driverRepo: deskDriverRepo, coordinator: harness.coordinator, goalCompiler, policyGate, fromNumber: '+15550000001', logger: harness.logger });

  const app = await buildApp({
    config,
    clock: harness.clock,
    db: harness.db,
    logger: harness.logger,
    coordinator: harness.coordinator,
    goalCompiler,
    policyGate,
    webhookIngestor,
    inboundRouter,
    twilioGateway: harness.twilio,
    signatureVerifier,
    eventBus: harness.eventBus,
    deskJoinService,
    checkinRoundService,
    ...(options.voiceLaunchService !== undefined
      ? { voiceLaunchService: options.voiceLaunchService }
      : {}),
    ...(hitlEscalator !== undefined ? { hitlEscalator } : {}),
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    harness,
    app,
    port,
    ...(hitlEscalator !== undefined ? { hitlEscalator } : {}),
    close: async () => {
      await app.close();
      await harness.db.close();
    },
  };
}

export async function seedOwnerEndpoint(db: DbClient, address: string): Promise<void> {
  await db.transaction((tx) =>
    new UserEndpointRepo().upsert(tx, {
      id: `ue_owner_${address}`,
      userKey: OWNER_USER_KEY,
      kind: address.startsWith('sip:') ? 'sip' : 'phone',
      address,
      createdAt: '2026-12-02T12:00:00.000Z',
    }),
  );
}

export function signTwilioParams(
  path: string,
  params: Record<string, string>,
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = `https://example.ngrok.io${path}`;
  for (const key of sortedKeys) {
    data += `${key}${params[key]}`;
  }
  return createHmac('sha1', 'test-twilio-auth-token').update(data).digest('base64');
}
