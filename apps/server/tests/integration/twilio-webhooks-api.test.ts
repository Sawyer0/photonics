import { afterEach, describe, expect, it, vi } from 'vitest';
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
      goal: 'Book dental cleaning',
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: {
        ring_timeout_ms: 14000,
        coalesce_window_ms: 2000,
        sms_fallback: true,
        user_phone: '+15559990000',
      },
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      fan_in_mode: 'FIRST_MATCH' as const,
      commit_authority: 'AUTO_COMMIT' as const,
      fan_in_barrier_sec: 30,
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

  it('records STIR/SHAKEN attestation without phone numbers or PINs', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const infoSpy = vi.spyOn(server.harness.logger, 'info');
    const voiceParams = {
      From: '+15551112222',
      To: '+15550000001',
      CallSid: 'CA_ATTEST_1',
      StirVerstat: 'TN-Validation-Passed-A',
    };
    const res = await server.app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/voice',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/voice',
          voiceParams,
        ),
      },
      payload: voiceParams,
    });
    expect(res.statusCode).toBe(200);
    const logged = infoSpy.mock.calls
      .map((call) => JSON.stringify(call))
      .find((entry) => entry.includes('inbound_voice_attestation'));
    expect(logged).toBeDefined();
    expect(logged).toContain('TN-Validation-Passed-A');
    expect(logged).toContain('CA_ATTEST_1');
    expect(logged).not.toContain('+15551112222');
    expect(logged).not.toContain('+15550000001');
    infoSpy.mockRestore();
  });

  it('rejects valid-signature malformed webhook payloads and missing context with 400', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;

    await harness.coordinator.createCampaign({
      campaign_id: 'cmp_webhook_1',
      plugin_id: 'appointment_booking',
      goal: 'Book dental cleaning',
      hard_constraints: [],
      ranking_rules: [],
      hitl_policy: {
        ring_timeout_ms: 14000,
        coalesce_window_ms: 2000,
        sms_fallback: true,
        user_phone: '+15559990000',
      },
      targets: [
        {
          id: 't1',
          name: 'Smile Dental',
          phone: '+15551112222',
        },
      ],
      max_concurrency: 1,
      fan_in_mode: 'FIRST_MATCH' as const,
      commit_authority: 'AUTO_COMMIT' as const,
      fan_in_barrier_sec: 30,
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
