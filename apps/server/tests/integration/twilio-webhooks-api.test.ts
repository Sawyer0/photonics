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
    const { app } = server;

    const statusParams = {
      CallSid: 'CA_STATUS_1',
      CallStatus: 'completed',
      SequenceNumber: '1',
    };
    const statusRes1 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/status',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/status',
          statusParams,
        ),
      },
      payload: statusParams,
    });
    expect(statusRes1.statusCode).toBe(200);
    expect(statusRes1.json()).toEqual({ accepted: true, duplicate: false });

    const statusRes2 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/twilio/status',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/status',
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
      url: '/v1/webhooks/twilio/amd',
      headers: {
        'x-twilio-signature': signTwilioParams(
          '/v1/webhooks/twilio/amd',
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
});
