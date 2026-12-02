import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ExternalGatewayError } from '../../src/infra/errors.js';
import {
  GeminiProvider,
  type GeminiSdkClient,
} from '../../src/infra/llm/gemini-provider.js';
import { makeHttpError } from '../harness/gateway-http-error.js';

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

  it('uses the request timeout override for SDK attempts', async () => {
    vi.useFakeTimers();
    const requestController = new AbortController();
    let attemptSignal: AbortSignal | undefined;
    const provider = new GeminiProvider({
      apiKey: 'test-key',
      timeoutMs: 60_000,
      sdkClient: {
        models: {
          generateContent: async (params) => {
            attemptSignal = params.config.abortSignal;
            if (attemptSignal === undefined) {
              throw new Error('SDK attempt signal was not provided');
            }
            return new Promise<{ readonly text?: string | undefined }>((_resolve, reject) => {
              attemptSignal?.addEventListener(
                'abort',
                () => reject(new ExternalGatewayError('SDK attempt aborted')),
                { once: true },
              );
            });
          },
          generateContentStream: async () => (async function* () {})(),
        },
      },
    });
    const generation = provider.generateStructuredJson({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      schema: z.object({}),
      timeoutMs: 20,
      signal: requestController.signal,
    });

    try {
      await vi.advanceTimersByTimeAsync(20);
      const requestTimeoutAborted = attemptSignal?.aborted ?? false;
      requestController.abort();
      await expect(generation).rejects.toThrow(ExternalGatewayError);
      expect(requestTimeoutAborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
