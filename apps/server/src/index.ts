import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { SystemClock } from './infra/clock.js';
import { runMigrations } from './infra/db/migrator.js';
import { PostgresClient } from './infra/db/postgres-client.js';
import { CampaignRepo } from './infra/db/repositories/campaign.repo.js';
import { CheckpointRepo } from './infra/db/repositories/checkpoint.repo.js';
import { EventLogRepo } from './infra/db/repositories/event-log.repo.js';
import { IdempotencyRepo } from './infra/db/repositories/idempotency.repo.js';
import { RoutingRepo } from './infra/db/repositories/routing.repo.js';
import { SuppressionRepo } from './infra/db/repositories/suppression.repo.js';
import { TimerRepo } from './infra/db/repositories/timer.repo.js';
import { SqliteClient } from './infra/db/sqlite-client.js';
import { GeminiProvider } from './infra/llm/gemini-provider.js';
import type { LlmGateway } from './infra/llm/llm-gateway.js';
import { OpenAIProvider } from './infra/llm/openai-provider.js';
import { createLogger } from './infra/logger.js';
import { createTwilioSignatureVerifier } from './infra/twilio/signature.js';
import { TwilioClient } from './infra/twilio/twilio-client.js';
import { InboundRouter } from './modules/channel-router/inbound-router.js';
import { SmsFactParser } from './modules/channel-router/sms-fact-parser.js';
import { WebhookIngestor } from './modules/channel-router/webhook-ingestor.js';
import { CampaignMailbox } from './modules/coordinator/campaign-mailbox.js';
import { EventBus } from './modules/coordinator/event-bus.js';
import { StateReplayer } from './modules/coordinator/state-replayer.js';
import { SwarmCoordinator } from './modules/coordinator/swarm-coordinator.js';
import { GoalCompilerService } from './modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from './modules/plugins/plugin-registry.js';
import { PolicyGateService } from './modules/policy-gate/policy-gate.service.js';

function createLlmGateway(config: ReturnType<typeof loadConfig>): LlmGateway {
  if (config.LLM_PROVIDER === 'gemini' && config.GEMINI_API_KEY) {
    return new GeminiProvider({ apiKey: config.GEMINI_API_KEY });
  }
  if (config.LLM_PROVIDER === 'openai' && config.OPENAI_API_KEY) {
    return new OpenAIProvider({ apiKey: config.OPENAI_API_KEY });
  }
  return {
    async *streamChat() {
      throw new Error('No LLM provider configured');
    },
    async generateStructuredJson() {
      throw new Error('No LLM provider configured');
    },
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const clock = new SystemClock();

  const db =
    config.DB_DIALECT === 'postgres' && config.DATABASE_URL
      ? new PostgresClient(config.DATABASE_URL)
      : new SqliteClient(config.SQLITE_PATH);

  await runMigrations(db);

  const eventBus = new EventBus();
  const coordinator = new SwarmCoordinator({
    db,
    clock,
    logger,
    eventBus,
    mailbox: new CampaignMailbox(),
    campaignRepo: new CampaignRepo(),
    eventLogRepo: new EventLogRepo(),
    checkpointRepo: new CheckpointRepo(),
    timerRepo: new TimerRepo(),
    replayer: new StateReplayer(),
    lockLeaseSec: config.LOCK_LEASE_SEC,
  });

  const pluginRegistry = new PluginRegistry();
  const llm = createLlmGateway(config);
  const goalCompiler = new GoalCompilerService(llm, pluginRegistry);
  const policyGate = new PolicyGateService({
    suppressionRepo: new SuppressionRepo(),
    clock,
    callingWindowStartHour: config.CALLING_WINDOW_START_HOUR,
    callingWindowEndHour: config.CALLING_WINDOW_END_HOUR,
  });

  const twilioGateway = new TwilioClient({
    accountSid: config.TWILIO_ACCOUNT_SID ?? '',
    authToken: config.TWILIO_AUTH_TOKEN ?? '',
    apiKeySid: config.TWILIO_API_KEY ?? '',
    apiKeySecret: config.TWILIO_API_SECRET ?? '',
    twimlAppSid: config.TWILIO_TWIML_APP_SID ?? '',
  });
  const signatureVerifier = createTwilioSignatureVerifier(
    config.TWILIO_AUTH_TOKEN ?? '',
  );
  const idempotencyRepo = new IdempotencyRepo();
  const webhookIngestor = new WebhookIngestor({
    db,
    clock,
    idempotencyRepo,
    coordinator,
    logger,
    maxCallAttempts: config.MAX_CALL_ATTEMPTS,
    baseBackoffMs: config.RETRY_BASE_SEC * 1000,
  });
  const inboundRouter = new InboundRouter({
    db,
    clock,
    routingRepo: new RoutingRepo(),
    coordinator,
    webhookIngestor,
    smsFactParser: new SmsFactParser({ llmGateway: llm, logger }),
    conversationRelayWsUrl: `${config.PUBLIC_BASE_URL.replace(/^http/, 'ws')}/v1/twilio/conversation-relay`,
    logger,
  });

  const app = await buildApp({
    config,
    clock,
    db,
    logger,
    coordinator,
    goalCompiler,
    policyGate,
    webhookIngestor,
    inboundRouter,
    twilioGateway,
    signatureVerifier,
    eventBus,
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'server_shutting_down');
    await app.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  logger.info({ port: config.PORT }, 'server_listening');
}

void main();
