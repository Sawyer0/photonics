import { afterEach, describe, expect, it } from 'vitest';
import { setupServer, signTwilioParams } from '../harness/http-api-test-harness.js';

describe('Twilio webhook API integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it('wires status, AMD, and SMS webhooks to their routers', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;

    await harness.coordinator.createCampaign({
      campaign_id: 'cmp_webhook_1',
      plugin_id: 'appointment_booking',
      user_id: 'user-1',
      user_phone: '+15559990000',
      user_pin_hash: 'hash-not-plaintext',
      goal: 'Book dental cleaning',
      caller_name: 'Alex',
      hard_constraints: [],
      soft_preferences: {},
      ranking_rules: [],
      hitl_policy: {
        escalate_on_missing_facts: true,
        fallback_to_control_room: true,
      },
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      ttl_seconds: 600,
      fan_in_barrier_seconds: 30,
      created_at: '2026-12-02T12:00:00.000Z',
      expires_at: '2026-12-02T13:00:00.000Z',
    });

    const statusQuery =
      '?campaignId=cmp_webhook_1&targetCallId=cmp_webhook_1:t1&attemptCount=1&expiresAtIso=2026-12-02T13:00:00.000Z';
    const statusParams = {
      CallSid: 'CA_STATUS_1',
      CallStatus: 'completed',
      SequenceNumber: '1',
    };
    const statusRes1 = await app.inject({
      method: 'POST',
      url: `/v1/webhooks/twilio/status${statusQuery}`,
      headers: {
        'x-twilio-signature': signTwilioParams(
          `/v1/webhooks/twilio/status${statusQuery}`,
          statusParams,
        ),
      },
      payload: statusParams,
    });
    expect(statusRes1.statusCode).toBe(200);
    expect(statusRes1.json()).toEqual({ accepted: true, duplicate: false });

    const statusRes2 = await app.inject({
      method: 'POST',
      url: `/v1/webhooks/twilio/status${statusQuery}`,
      headers: {
        'x-twilio-signature': signTwilioParams(
          `/v1/webhooks/twilio/status${statusQuery}`,
          statusParams,
        ),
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
      url: `/v1/webhooks/twilio/amd${statusQuery}`,
      headers: {
        'x-twilio-signature': signTwilioParams(
          `/v1/webhooks/twilio/amd${statusQuery}`,
          amdParams,
        ),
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
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/sms',
          smsParams,
        ),
      },
      payload: smsParams,
    });
    expect(smsRes.statusCode).toBe(200);
    expect(smsRes.headers['content-type']).toContain('application/xml');
    expect(smsRes.body).toContain('<Response></Response>');
  });

  it('rejects valid-signature malformed webhook payloads and missing context with 400', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;

    await harness.coordinator.createCampaign({
      campaign_id: 'cmp_webhook_1',
      plugin_id: 'appointment_booking',
      user_id: 'user-1',
      user_phone: '+15559990000',
      user_pin_hash: 'hash-not-plaintext',
      goal: 'Book dental cleaning',
      caller_name: 'Alex',
      hard_constraints: [],
      soft_preferences: {},
      ranking_rules: [],
      hitl_policy: {
        escalate_on_missing_facts: true,
        fallback_to_control_room: true,
      },
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      ttl_seconds: 600,
      fan_in_barrier_seconds: 30,
      created_at: '2026-12-02T12:00:00.000Z',
      expires_at: '2026-12-02T13:00:00.000Z',
    });

    const missingContextStatus = {
      CallSid: 'CA_MISSING_CTX',
      CallStatus: 'completed',
    };
    const statusMissingCtxRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/status',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/status',
          missingContextStatus,
        ),
      },
      payload: missingContextStatus,
    });
    expect(statusMissingCtxRes.statusCode).toBe(400);

    const invalidAttemptUrl =
      '/v1/webhooks/twilio/amd?campaignId=cmp_1&targetCallId=t1&attemptCount=0&expiresAtIso=not-a-date';
    const invalidAttemptRes = await app.inject({
      method: 'POST',
      url: invalidAttemptUrl,
      headers: {
        'x-twilio-signature': signTwilioParams(invalidAttemptUrl, missingContextStatus),
      },
      payload: missingContextStatus,
    });
    expect(invalidAttemptRes.statusCode).toBe(400);

    const malformedVoice = { From: '+15551112222' };
    const voiceRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/voice',
      headers: {
        'x-twilio-signature': signTwilioParams('/v1/webhooks/twilio/voice', malformedVoice),
      },
      payload: malformedVoice,
    });
    expect(voiceRes.statusCode).toBe(400);

    const malformedConference = { CallSid: 'CA_CONF_1' };
    const conferenceRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/conference',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/conference',
          malformedConference,
        ),
      },
      payload: malformedConference,
    });
    expect(conferenceRes.statusCode).toBe(400);

    const malformedSms = { From: '+15559998888', Body: 'hi' };
    const smsRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/sms',
      headers: {
        'x-twilio-signature': signTwilioParams('/v1/webhooks/twilio/sms', malformedSms),
      },
      payload: malformedSms,
    });
    expect(smsRes.statusCode).toBe(400);
  });
});
