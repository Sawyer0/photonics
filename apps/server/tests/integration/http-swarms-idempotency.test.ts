import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_API_KEY,
  seedOwnerEndpoint,
  setupServer,
} from '../harness/http-api-test-harness.js';

describe('HTTP swarm mutation idempotency', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it('requires Idempotency-Key on mutations, replays stored results, and rejects conflicts', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;
    await seedOwnerEndpoint(harness.db, '+15559998888');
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
