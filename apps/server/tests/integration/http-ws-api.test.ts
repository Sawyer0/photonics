import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { SuppressionRepo } from '../../src/infra/db/repositories/suppression.repo.js';
import { createTwilioSignatureVerifier } from '../../src/infra/twilio/signature.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { SmsFactParser } from '../../src/modules/channel-router/sms-fact-parser.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import { GoalCompilerService } from '../../src/modules/goal-compiler/goal-compiler.service.js';
import { PluginRegistry } from '../../src/modules/plugins/plugin-registry.js';
import { PolicyGateService } from '../../src/modules/policy-gate/policy-gate.service.js';
import { createTestHarness } from '../harness/test-harness.js';

const TEST_API_KEY = 'test-swarm-api-key-12345';

async function setupServer() {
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
  });

  const pluginRegistry = new PluginRegistry();
  pluginRegistry.register({
    id: 'appointment_booking',
    display_name: 'Appointment Booking',
    default_mode: 'BOOKING',
    default_constraints: [],
    default_hitl_policy: {
      mode: 'CALL_OR_SMS',
      user_phone: '+15559998888',
      ring_timeout_sec: 14,
      allow_proactive_sms: true,
    },
    prompt_instructions: 'Book an appointment.',
    stt_hints: [],
    compileGoal: () => ({ hard_constraints: [], ranking_rules: [] }),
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
    smsFactParser: new SmsFactParser({ llmGateway: harness.llm, logger: harness.logger }),
    conversationRelayWsUrl: 'wss://example.ngrok.io/v1/twilio/conversation-relay',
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
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return { harness, app, port };
}

describe('HTTP & WebSocket API integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('rejects unauthenticated requests with 401 and serves health endpoints', async () => {
    const { app, harness } = await setupServer();
    cleanups.push(async () => {
      await app.close();
      await harness.db.close();
    });

    const healthRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json()).toEqual({ ok: true });

    const readyRes = await app.inject({ method: 'GET', url: '/readyz' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toEqual({ ok: true });

    const unauthSwarms = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      payload: {},
    });
    expect(unauthSwarms.statusCode).toBe(401);

    const badAuthSwarms = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: { authorization: 'Bearer wrong-key' },
      payload: {},
    });
    expect(badAuthSwarms.statusCode).toBe(401);
  });

  it('creates swarm, injects facts, redeems single-use ws-ticket, and executes takeover', async () => {
    const { app, harness, port } = await setupServer();
    cleanups.push(async () => {
      await app.close();
      await harness.db.close();
    });

    const authHeaders = { authorization: `Bearer ${TEST_API_KEY}` };

    harness.llm.enqueueStructuredResponse({
      hard_constraints: [],
      ranking_rules: [],
      stt_hints: [],
    });

    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: authHeaders,
      payload: {
        plugin_id: 'appointment_booking',
        goal: 'Book a haircut tomorrow afternoon',
        targets: [
          { id: 'call_1', name: 'Salon A', phone: '+15551112222' },
        ],
        hitl_policy: {
          mode: 'CALL_OR_SMS',
          user_phone: '+15559998888',
          ring_timeout_sec: 14,
          allow_proactive_sms: true,
        },
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const created = createRes.json<{
      campaign_id: string;
      status: string;
      spec: { campaign_id: string };
    }>();
    expect(created.campaign_id).toMatch(/^cmp_/);
    expect(created.status).toBe('ACTIVE');

    const factsRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${created.campaign_id}/facts`,
      headers: authHeaders,
      payload: {
        facts: { preferred_stylist: 'Alex' },
        source: 'USER_UI',
      },
    });
    expect(factsRes.statusCode).toBe(200);
    const factsBody = factsRes.json<{
      campaign_id: string;
      blackboard_version: number;
      verified_user_facts: Record<string, unknown>;
    }>();
    expect(factsBody.verified_user_facts.preferred_stylist).toBe('Alex');
    expect(factsBody.blackboard_version).toBeGreaterThanOrEqual(1);

    const ticketRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${created.campaign_id}/ws-ticket`,
      headers: authHeaders,
    });
    expect(ticketRes.statusCode).toBe(200);
    const { ticket } = ticketRes.json<{ ticket: string; expires_at: string }>();
    expect(ticket.length).toBe(64);

    const wsUrl = `ws://127.0.0.1:${port}/v1/swarms/${created.campaign_id}/events?ticket=${ticket}`;
    const ws1 = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws1.addEventListener('open', () => resolve(), { once: true });
      ws1.addEventListener('error', (err) => reject(err), { once: true });
    });

    const receivedPromise = new Promise<string>((resolve) => {
      ws1.addEventListener(
        'message',
        (event) => resolve(typeof event.data === 'string' ? event.data : String(event.data)),
        { once: true },
      );
    });

    harness.eventBus.publish({
      event_id: 'evt_test_1',
      campaign_id: created.campaign_id,
      type: 'BLACKBOARD_UPDATED',
      occurred_at: harness.clock.now().toISOString(),
      blackboard_version: factsBody.blackboard_version,
      payload: { source: 'test' },
    });

    const receivedRaw = await receivedPromise;
    const received = JSON.parse(receivedRaw) as { type: string; campaign_id: string };
    expect(received.type).toBe('BLACKBOARD_UPDATED');
    expect(received.campaign_id).toBe(created.campaign_id);
    ws1.close();

    // Replay of the same single-use ticket must be rejected with 4401
    const wsReplay = new WebSocket(wsUrl);
    const replayCloseCode = await new Promise<number>((resolve) => {
      wsReplay.addEventListener('close', (event) => resolve(event.code), { once: true });
    });
    expect(replayCloseCode).toBe(4401);

    const takeoverRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${created.campaign_id}/calls/call_1/takeover`,
      headers: authHeaders,
      payload: {
        conference_sid: 'CF123',
        ai_participant_call_sid: 'CA_AI_123',
      },
    });
    expect(takeoverRes.statusCode).toBe(200);
    expect(harness.twilio.outboundCalls.length).toBe(1);
  });

  it('wires /v1/webhooks/twilio/status, amd, and sms to WebhookIngestor and InboundRouter', async () => {
    const { app } = await setupServer();

    const sign = (path: string, params: Record<string, string>): string => {
      const sorted = Object.keys(params).sort();
      let data = `https://example.ngrok.io${path}`;
      for (const k of sorted) {
        data += `${k}${params[k]}`;
      }
      return createHmac('sha1', 'test-twilio-auth-token').update(data).digest('base64');
    };

    const statusParams = {
      CallSid: 'CA_STATUS_1',
      CallStatus: 'completed',
      SequenceNumber: '1',
    };
    const statusRes1 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/status',
      headers: {
        'x-twilio-signature': sign('/v1/webhooks/twilio/status', statusParams),
      },
      payload: statusParams,
    });
    expect(statusRes1.statusCode).toBe(200);
    expect(statusRes1.json()).toEqual({ accepted: true, duplicate: false });

    const statusRes2 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/status',
      headers: {
        'x-twilio-signature': sign('/v1/webhooks/twilio/status', statusParams),
      },
      payload: statusParams,
    });
    expect(statusRes2.statusCode).toBe(200);
    expect(statusRes2.json()).toEqual({ accepted: true, duplicate: true });

    const amdParams = {
      CallSid: 'CA_AMD_1',
      CallStatus: 'in-progress',
      AnsweredBy: 'human',
      SequenceNumber: '1',
    };
    const amdRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/amd',
      headers: {
        'x-twilio-signature': sign('/v1/webhooks/twilio/amd', amdParams),
      },
      payload: amdParams,
    });
    expect(amdRes.statusCode).toBe(200);
    expect(amdRes.json()).toEqual({ accepted: true, duplicate: false });

    const smsParams = {
      MessageSid: 'SM_TEST_1',
      From: '+15559998888',
      To: '+15550000001',
      Body: 'My DOB is 1990-01-01',
    };
    const smsRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/sms',
      headers: {
        'x-twilio-signature': sign('/v1/webhooks/twilio/sms', smsParams),
      },
      payload: smsParams,
    });
    expect(smsRes.statusCode).toBe(200);
    expect(smsRes.headers['content-type']).toContain('application/xml');
    expect(smsRes.body).toContain('<Response></Response>');
  });
});
