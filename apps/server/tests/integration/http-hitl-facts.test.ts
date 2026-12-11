import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { HitlRepo } from '../../src/infra/db/repositories/hitl.repo.js';
import { TEST_API_KEY, setupServer } from '../harness/http-api-test-harness.js';

const authHeaders = () => ({
  authorization: `Bearer ${TEST_API_KEY}`,
  'idempotency-key': `hitl-facts-${randomUUID()}`,
});

describe('Control Room HITL fact injection', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('resolves an open escalation and resumes the call when facts are injected', async () => {
    const server = await setupServer({ withHitlEscalator: true });
    cleanups.push(server.close);
    const { app, harness, hitlEscalator } = server;
    if (hitlEscalator === undefined) {
      throw new Error('HITL escalator was not constructed');
    }

    harness.llm.enqueueStructuredResponse({
      hard_constraints: [],
      ranking_rules: [],
      stt_hints: [],
    });
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/swarms',
      headers: authHeaders(),
      payload: {
        plugin_id: 'appointment_booking',
        goal: 'Book a haircut',
        targets: [{ id: 'call_1', name: 'Salon A', phone: '+15551112222' }],
        hitl_policy: { user_phone: '+15559998888' },
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const campaignId = createRes.json<{ campaign_id: string }>().campaign_id;

    const escalation = await hitlEscalator.escalate({
      campaignId,
      targetCallId: `${campaignId}:call_1`,
      conferenceSid: 'CF_TEST',
      businessCallSid: 'CA_TEST',
      missingFactKeys: ['deposit_approved'],
      questionForUser: 'Approve the deposit?',
      userPhone: null,
      allowHoldAndCallUser: true,
    });
    expect(escalation.status).toBe('AWAITING_USER_INFO');

    const openBefore = await harness.db.transaction((tx) =>
      new HitlRepo().listOpenByCampaign(tx, campaignId),
    );
    expect(openBefore.length).toBeGreaterThan(0);

    const factsRes = await app.inject({
      method: 'POST',
      url: `/v1/swarms/${campaignId}/facts`,
      headers: authHeaders(),
      payload: { facts: { deposit_approved: true }, source: 'USER_UI' },
    });
    expect(factsRes.statusCode, factsRes.body).toBe(200);
    expect(
      factsRes.json<{ verified_user_facts: Record<string, unknown> }>()
        .verified_user_facts['deposit_approved'],
    ).toBe(true);

    const openAfter = await harness.db.transaction((tx) =>
      new HitlRepo().listOpenByCampaign(tx, campaignId),
    );
    expect(openAfter).toHaveLength(0);
  });
});
