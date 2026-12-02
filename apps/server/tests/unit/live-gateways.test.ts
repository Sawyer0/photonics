import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ExternalGatewayError } from '../../src/infra/errors.js';
import {
  GeminiProvider,
  type GeminiSdkClient,
} from '../../src/infra/llm/gemini-provider.js';
import {
  OpenAIProvider,
  type OpenAiSdkClient,
} from '../../src/infra/llm/openai-provider.js';
import {
  TwilioClient,
  type TwilioSdkClient,
} from '../../src/infra/twilio/twilio-client.js';

function makeHttpError(status: number, message: string): Error & { status: number } {
  const err = new Error(message);
  return Object.assign(err, { status });
}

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
      conferences: (_sidOrName: string) => ({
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
          },
        ),
      }),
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
    expect(participantsCreated[0]?.['to']).toBe('app:conf-1');

    await client.setParticipantHold({
      conferenceSid: 'CF_1',
      callSid: 'CA_123',
      hold: true,
    });
    expect(participantUpdates[0]?.['hold']).toBe(true);

    await client.bridgeUserTakeover({
      conferenceName: 'conf-1',
      userPhone: '+15559998888',
      from: '+15550001111',
      statusCallbackUrl: 'https://example.com/status',
    });
    expect(participantsCreated[1]?.['to']).toBe('+15559998888');

    await client.disconnectParticipant({ conferenceSid: 'CF_1', callSid: 'CA_PARTICIPANT' });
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
      conferences: () => ({
        participants: Object.assign(
          () => ({ update: async () => ({}), remove: async () => ({}) }),
          { create: async () => ({ callSid: 'CA_1' }) },
        ),
      }),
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
});

describe('GeminiProvider', () => {
  it('validates structured JSON and streams chat chunks', async () => {
    let attempts = 0;
    const sdkClient: GeminiSdkClient = {
      models: {
        generateContent: async (params) => {
          attempts += 1;
          expect(params.config.maxOutputTokens).toBe(256);
          if (attempts === 1) {
            throw makeHttpError(503, 'Service Unavailable');
          }
          return { text: JSON.stringify({ answer: 'ok', count: 2 }) };
        },
        generateContentStream: async () => {
          async function* gen(): AsyncIterable<{ readonly text: string }> {
            yield { text: 'Hello ' };
            yield { text: 'world' };
          }
          return gen();
        },
      },
    };

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      sdkClient,
      sleep: async () => {},
      random: () => 0.5,
    });

    const output = await provider.generateStructuredJson({
      systemPrompt: 'Return JSON',
      userPrompt: 'Say ok',
      schema: z.object({ answer: z.string(), count: z.number() }),
      maxOutputTokens: 256,
    });
    expect(output).toEqual({ answer: 'ok', count: 2 });
    expect(attempts).toBe(2);

    const chunks: string[] = [];
    for await (const chunk of provider.streamChat({
      messages: [
        { role: 'system', content: 'Be brief' },
        { role: 'user', content: 'Hi' },
      ],
    })) {
      if (!chunk.done) {
        chunks.push(chunk.text);
      }
    }
    expect(chunks.join('')).toBe('Hello world');
  });

  it('aborts when AbortSignal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      sdkClient: {
        models: {
          generateContent: async () => ({ text: '{}' }),
          generateContentStream: async () => (async function* () {})(),
        },
      },
    });

    await expect(
      provider.generateStructuredJson({
        systemPrompt: 'sys',
        userPrompt: 'usr',
        schema: z.object({}),
        signal: controller.signal,
      }),
    ).rejects.toThrow(ExternalGatewayError);
  });
});

describe('OpenAIProvider', () => {
  it('validates structured JSON and streams chat chunks', async () => {
    let attempts = 0;
    const sdkClient: OpenAiSdkClient = {
      chat: {
        completions: {
          create: async (body) => {
            if (body.stream) {
              async function* gen(): AsyncIterable<{
                readonly choices: ReadonlyArray<{ readonly delta: { readonly content: string } }>;
              }> {
                yield { choices: [{ delta: { content: 'Stream ' } }] };
                yield { choices: [{ delta: { content: 'done' } }] };
              }
              return gen();
            }
            attempts += 1;
            if (attempts === 1) {
              throw makeHttpError(429, 'Rate limited');
            }
            return { choices: [{ message: { content: JSON.stringify({ ok: true }) } }] };
          },
        },
      },
    };

    const provider = new OpenAIProvider({
      apiKey: 'test-key',
      sdkClient,
      sleep: async () => {},
      random: () => 0.5,
    });

    const parsed = await provider.generateStructuredJson({
      systemPrompt: 'Return JSON',
      userPrompt: 'Ping',
      schema: z.object({ ok: z.boolean() }),
    });
    expect(parsed).toEqual({ ok: true });
    expect(attempts).toBe(2);

    const streamed: string[] = [];
    for await (const chunk of provider.streamChat({
      messages: [{ role: 'user', content: 'Hi' }],
    })) {
      if (!chunk.done) {
        streamed.push(chunk.text);
      }
    }
    expect(streamed.join('')).toBe('Stream done');
  });
});
