import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TEST_API_KEY, setupServer } from '../harness/http-api-test-harness.js';

describe('HTTP and WebSocket swarm API integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it('rejects unauthenticated requests with 401 and serves health endpoints', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app } = server;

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
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness, port } = server;
    const authHeaders = { authorization: `Bearer ${TEST_API_KEY}` };

    harness.llm.enqueueStructuredResponse({
      hard_constraints: [],
      ranking_rules: [],
      stt_hints: [],
    });

    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: {
        ...authHeaders,
        'idempotency-key': 'test-create-1',
      },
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

    const createdWithPin = createRes.json<{ pin?: string }>();
    expect(createdWithPin.pin).toMatch(/^\d{4}$/);

    harness.llm.enqueueStructuredResponse({
      hard_constraints: [],
      ranking_rules: [],
      stt_hints: [],
    });
    const retryRes = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: {
        ...authHeaders,
        'idempotency-key': 'test-create-1',
      },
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
    expect(retryRes.statusCode, retryRes.body).toBe(201);
    expect(retryRes.json<{ pin?: string }>().pin).toBeUndefined();

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/swarms',
      headers: authHeaders,
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json<{
      swarms: Array<{ campaign_id: string; status: string }>;
    }>();
    expect(listed.swarms[0]?.campaign_id).toBe(created.campaign_id);
    expect(listed.swarms.length).toBeLessThanOrEqual(20);

    const factsRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${created.campaign_id}/facts`,
      headers: {
        ...authHeaders,
        'idempotency-key': 'test-facts-1',
      },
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
      campaign_id: created.campaign_id,
      type: 'BLACKBOARD_UPDATED',
      occurred_at: harness.clock.now().toISOString(),
      blackboard_version: factsBody.blackboard_version,
      directive: 'CONTINUE',
      best_candidate: null,
    });

    const receivedValue: unknown = JSON.parse(await receivedPromise);
    const received = z.object({
      type: z.string(),
      campaign_id: z.string(),
    }).parse(receivedValue);
    expect(received.type).toBe('BLACKBOARD_UPDATED');
    expect(received.campaign_id).toBe(created.campaign_id);
    ws1.close();

    const wsReplay = new WebSocket(wsUrl);
    const replayCloseCode = await new Promise<number>((resolve) => {
      wsReplay.addEventListener('close', (event) => resolve(event.code), { once: true });
    });
    expect(replayCloseCode).toBe(4401);

    const takeoverRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${created.campaign_id}/calls/call_1/takeover`,
      headers: {
        ...authHeaders,
        'idempotency-key': 'test-takeover-1',
      },
      payload: {
        conference_sid: 'CF123',
        ai_participant_call_sid: 'CA_AI_123',
      },
    });
    expect(takeoverRes.statusCode).toBe(200);
    expect(harness.twilio.outboundCalls.length).toBe(1);
  });

  it('requires Idempotency-Key on mutations, replays stored results, and rejects conflicts', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;
    const compiledSpec = {
      hard_constraints: [],
      soft_preferences: [],
      ranking_rules: [],
    };
    harness.llm.enqueueStructuredResponse(compiledSpec);
    harness.llm.enqueueStructuredResponse(compiledSpec);
    harness.llm.enqueueStructuredResponse(compiledSpec);
    const authHeaders = { authorization: `Bearer ${TEST_API_KEY}` };
    const createPayload = {
      plugin_id: 'appointment_booking',
      goal: 'Book a haircut tomorrow afternoon',
      targets: [{ id: 'call_1', name: 'Salon A', phone: '+15551112222' }],
      hitl_policy: {
        mode: 'CALL_OR_SMS',
        user_phone: '+15559998888',
        ring_timeout_sec: 14,
        allow_proactive_sms: true,
      },
    };

    const firstCreate = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: { ...authHeaders, 'idempotency-key': 'idem-create-1' },
      payload: createPayload,
    });
    expect(firstCreate.statusCode, firstCreate.body).toBe(201);
    const firstBody = firstCreate.json<{ campaign_id: string; status: string }>();

    const missingCreate = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: authHeaders,
      payload: createPayload,
    });
    expect(missingCreate.statusCode).toBe(400);

    const replayCreate = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: { ...authHeaders, 'idempotency-key': 'idem-create-1' },
      payload: createPayload,
    });
    expect(replayCreate.statusCode).toBe(201);
    const replayBody = replayCreate.json<{ campaign_id: string; status: string }>();
    expect(replayBody.campaign_id).toBe(firstBody.campaign_id);

    const conflictCreate = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: { ...authHeaders, 'idempotency-key': 'idem-create-1' },
      payload: { ...createPayload, goal: 'Book a massage instead' },
    });
    expect(conflictCreate.statusCode).toBe(409);

    const missingTakeover = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${firstBody.campaign_id}/calls/call_1/takeover`,
      headers: authHeaders,
      payload: { conference_sid: 'CF123' },
    });
    expect(missingTakeover.statusCode).toBe(400);

    const firstTakeover = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${firstBody.campaign_id}/calls/call_1/takeover`,
      headers: { ...authHeaders, 'idempotency-key': 'idem-takeover-1' },
      payload: { conference_sid: 'CF123' },
    });
    expect(firstTakeover.statusCode).toBe(200);
    expect(harness.twilio.outboundCalls.length).toBe(1);

    const replayTakeover = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${firstBody.campaign_id}/calls/call_1/takeover`,
      headers: { ...authHeaders, 'idempotency-key': 'idem-takeover-1' },
      payload: { conference_sid: 'CF123' },
    });
    expect(replayTakeover.statusCode).toBe(200);
    expect(replayTakeover.json()).toEqual(firstTakeover.json());
    expect(harness.twilio.outboundCalls.length).toBe(1);
  });
});
