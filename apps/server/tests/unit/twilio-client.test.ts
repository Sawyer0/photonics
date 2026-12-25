import { describe, expect, it } from 'vitest';
import { ConfigError, ExternalGatewayError } from '../../src/infra/errors.js';
import {
  TwilioClient,
  type TwilioSdkClient,
} from '../../src/infra/twilio/twilio-client.js';
import { makeHttpError } from '../harness/gateway-http-error.js';

describe('TwilioClient', () => {
  it('executes conference, participant, call, SMS, and voice token operations', async () => {
    const callsCreated: Array<Record<string, unknown>> = [];
    const participantsCreated: Array<Record<string, unknown>> = [];
    const participantUpdates: Array<Record<string, unknown>> = [];
    const removedParticipants: string[] = [];
    const canceledCalls: string[] = [];
    const smsSent: Array<Record<string, unknown>> = [];

    const callsFn = Object.assign(
      (callSid: string) => ({
        update: async (params: { readonly status: 'canceled' | 'completed' }): Promise<unknown> => {
          canceledCalls.push(`${callSid}:${params.status}`);
          return {};
        },
      }),
      {
        create: async (params: Record<string, unknown>): Promise<{ readonly sid: string }> => {
          callsCreated.push(params);
          return { sid: 'CA_123' };
        },
      },
    );

    const sdkClient: TwilioSdkClient = {
      calls: callsFn,
      conferences: Object.assign(
        (_sidOrName: string) => ({
          update: async (_params: { readonly status: 'completed' }): Promise<unknown> => ({}),
          participants: Object.assign(
            (callSid: string) => ({
              update: async (params: Record<string, unknown>): Promise<unknown> => {
                participantUpdates.push({ callSid, ...params });
                return {};
              },
              remove: async (): Promise<unknown> => {
                removedParticipants.push(callSid);
                return {};
              },
            }),
            {
              create: async (
                params: Record<string, unknown>,
              ): Promise<{ readonly callSid: string }> => {
                participantsCreated.push(params);
                return { callSid: 'CA_PARTICIPANT' };
              },
              list: async () => [],
            },
          ),
        }),
        { list: async () => [] },
      ),
      messages: {
        create: async (params: Record<string, unknown>): Promise<{ readonly sid: string }> => {
          smsSent.push(params);
          return { sid: 'SM_123' };
        },
      },
    };

    const client = new TwilioClient({
      accountSid: 'AC00000000000000000000000000000000',
      authToken: 'auth-token',
      apiKeySid: 'SK00000000000000000000000000000000',
      apiKeySecret: 'api-key-secret',
      twimlAppSid: 'AP00000000000000000000000000000000',
      sdkClient,
    });

    const dial = await client.dialConferenceTarget({
      to: '+15551234567',
      from: '+15550001111',
      conferenceName: 'conf-1',
      statusCallbackUrl: 'https://example.com/status',
      twimlUrl: 'https://example.com/twiml',
      machineDetection: 'Enable',
    });
    expect(dial.callSid).toBe('CA_123');
    expect(callsCreated).toHaveLength(1);

    const ai = await client.attachAiParticipant({
      conferenceName: 'conf-1',
      from: '+15550001111',
      twimlUrl: 'https://example.com/ai',
      statusCallbackUrl: 'https://example.com/status',
    });
    expect(ai.callSid).toBe('CA_PARTICIPANT');
    expect(participantsCreated[0]?.['to']).toBe('app:AP00000000000000000000000000000000');

    await client.setParticipantHold({
      conferenceSid: 'CF00000000000000000000000000000001',
      callSid: 'CA_123',
      hold: true,
    });
    expect(participantUpdates[0]?.['hold']).toBe(true);

    await client.bridgeUserTakeover({
      conferenceName: 'conf-1',
      userEndpoint: '+15559998888',
      from: '+15550001111',
      statusCallbackUrl: 'https://example.com/status',
    });
    expect(participantsCreated[1]?.['to']).toBe('+15559998888');

    await client.disconnectParticipant({ conferenceSid: 'CF00000000000000000000000000000001', callSid: 'CA_PARTICIPANT' });
    expect(removedParticipants).toEqual(['CA_PARTICIPANT']);

    await client.dialUserHitl({
      to: '+15559998888',
      from: '+15550001111',
      twimlUrl: 'https://example.com/hitl',
      statusCallbackUrl: 'https://example.com/status',
      timeoutSeconds: 14,
    });
    expect(callsCreated[1]?.['timeout']).toBe(14);

    await client.cancelCall('CA_123');
    expect(canceledCalls).toEqual(['CA_123:canceled']);

    const sms = await client.sendSms({
      to: '+15559998888',
      from: '+15550001111',
      body: 'Need your input',
    });
    expect(sms.messageSid).toBe('SM_123');
    expect(smsSent).toHaveLength(1);

    const token = await client.mintVoiceToken('browser-user-1');
    expect(token.split('.')).toHaveLength(3);
  });

  it('retries transient 429/5xx errors with exponential backoff + jitter and fails on 400', async () => {
    let attempts = 0;
    const sleepDelays: number[] = [];

    const sdkClient: TwilioSdkClient = {
      calls: Object.assign(
        (_callSid: string) => ({ update: async () => ({}) }),
        {
          create: async () => ({ sid: 'CA_1' }),
        },
      ),
      conferences: Object.assign(
        () => ({
          update: async () => ({}),
          participants: Object.assign(
            () => ({ update: async () => ({}), remove: async () => ({}) }),
            { create: async () => ({ callSid: 'CA_1' }), list: async () => [] },
          ),
        }),
        { list: async () => [] },
      ),
      messages: {
        create: async () => {
          attempts += 1;
          if (attempts < 3) {
            throw makeHttpError(429, 'Too Many Requests');
          }
          return { sid: 'SM_RETRY_OK' };
        },
      },
    };

    const client = new TwilioClient({
      accountSid: 'AC000',
      authToken: 'tok',
      apiKeySid: 'SK000',
      apiKeySecret: 'sec',
      twimlAppSid: 'AP000',
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      sdkClient,
      sleep: async (ms: number) => {
        sleepDelays.push(ms);
      },
      random: () => 0.5,
    });

    const result = await client.sendSms({ to: '+1', from: '+2', body: 'hi' });
    expect(result.messageSid).toBe('SM_RETRY_OK');
    expect(attempts).toBe(3);
    expect(sleepDelays).toEqual([50, 100]);

    const badClient = new TwilioClient({
      accountSid: 'AC000',
      authToken: 'tok',
      apiKeySid: 'SK000',
      apiKeySecret: 'sec',
      twimlAppSid: 'AP000',
      maxAttempts: 3,
      sdkClient: {
        ...sdkClient,
        messages: {
          create: async () => {
            throw makeHttpError(400, 'Bad Request');
          },
        },
      },
    });
    await expect(badClient.sendSms({ to: '+1', from: '+2', body: 'hi' })).rejects.toThrow(
      ExternalGatewayError,
    );
  });

  it('rejects voice-token minting without browser token credentials', async () => {
    const client = new TwilioClient({
      accountSid: 'AC000',
      authToken: 'auth-token',
    });

    await expect(client.mintVoiceToken('browser-user')).rejects.toThrow(ConfigError);
  });

  it('resolves friendly conference names to in-progress Conference SID', async () => {
    const listCalls: Array<Record<string, unknown>> = [];
    const completed: string[] = [];
    const sdkClient: TwilioSdkClient = {
      calls: Object.assign((_callSid: string) => ({ update: async () => ({}) }), { create: async () => ({ sid: 'CA_1' }) }),
      conferences: Object.assign(
        (sid: string) => ({
          update: async () => { completed.push(sid); return {}; },
          participants: Object.assign(
            (_callSid: string) => ({ update: async () => ({}), remove: async () => ({}) }),
            { create: async () => ({ callSid: 'CA_P' }), list: async () => [] },
          ),
        }),
        { list: async (params: { friendlyName?: string; status?: string; limit?: number }) => { listCalls.push({ ...params }); return [{ sid: 'CF11111111111111111111111111111111' }]; } },
      ),
      messages: { create: async () => ({ sid: 'SM_1' }) },
    };

    const client = new TwilioClient({ accountSid: 'AC00000000000000000000000000000000', authToken: 'auth-token', sdkClient });
    await client.completeConference('my-friendly-conf');

    expect(listCalls).toEqual([{ friendlyName: 'my-friendly-conf', status: 'in-progress', limit: 1 }]);
    expect(completed).toEqual(['CF11111111111111111111111111111111']);
  });

  it('fails loudly when friendly conference name cannot be resolved', async () => {
    const sdkClient: TwilioSdkClient = {
      calls: Object.assign((_callSid: string) => ({ update: async () => ({}) }), { create: async () => ({ sid: 'CA_1' }) }),
      conferences: Object.assign(
        (_sid: string) => ({
          update: async () => ({}),
          participants: Object.assign(
            (_callSid: string) => ({ update: async () => ({}), remove: async () => ({}) }),
            { create: async () => ({ callSid: 'CA_P' }), list: async () => [] },
          ),
        }),
        { list: async () => [] },
      ),
      messages: { create: async () => ({ sid: 'SM_1' }) },
    };

    const client = new TwilioClient({ accountSid: 'AC00000000000000000000000000000000', authToken: 'auth-token', sdkClient });
    await expect(client.completeConference('missing-conf')).rejects.toBeInstanceOf(ExternalGatewayError);
  });
});
