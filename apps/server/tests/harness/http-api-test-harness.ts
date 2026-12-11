import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { createTwilioSignatureVerifier } from '../../src/infra/twilio/signature.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import { GoalCompilerService } from '../../src/modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from '../../src/modules/plugins/plugin-registry.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';
import type { VoiceLaunchService } from '../../src/modules/coordinator/voice-launch.js';
import { createTestHarness } from './test-harness.js';

export const TEST_API_KEY = 'test-swarm-api-key-12345';

export interface HttpApiTestServer {
  readonly app: FastifyInstance;
  readonly harness: Awaited<ReturnType<typeof createTestHarness>>;
  readonly port: number;
  close(): Promise<void>;
}

export async function setupServer(options: {
  readonly voiceLaunchService?: VoiceLaunchService;
  readonly env?: Readonly<Record<string, string>>;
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
    coordinator: harness.coordinator,
    webhookIngestor,
    conversationRelayWsUrl: 'wss://example.ngrok.io/v1/twilio/conversation-relay',
    nearMissSmsApprovalEnabled: false,
    logger: harness.logger,
  });
  const signatureVerifier = createTwilioSignatureVerifier('test-twilio-auth-token');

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
    ...(options.voiceLaunchService !== undefined
      ? { voiceLaunchService: options.voiceLaunchService }
      : {}),
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    harness,
    app,
    port,
    close: async () => {
      await app.close();
      await harness.db.close();
    },
  };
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
