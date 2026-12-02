import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ExternalGatewayError } from '../../src/infra/errors.js';
import {
  OpenAIProvider,
  type OpenAiSdkClient,
  type OpenAiSdkCompletionResponse,
} from '../../src/infra/llm/openai-provider.js';
import { makeHttpError } from '../harness/gateway-http-error.js';

describe('OpenAIProvider', () => {
  it('validates structured JSON and streams chat chunks', async () => {
    let attempts = 0;
    function createCompletion(
      body: Parameters<OpenAiSdkClient['chat']['completions']['create']>[0] & { stream?: false },
    ): Promise<OpenAiSdkCompletionResponse>;
    function createCompletion(
      body: Parameters<OpenAiSdkClient['chat']['completions']['create']>[0] & { stream: true },
    ): Promise<AsyncIterable<{ readonly choices: ReadonlyArray<{ readonly delta: { readonly content: string } }> }>>;
    async function createCompletion(
      body: { readonly stream?: boolean },
    ): Promise<
      | OpenAiSdkCompletionResponse
      | AsyncIterable<{ readonly choices: ReadonlyArray<{ readonly delta: { readonly content: string } }> }>
    > {
      if (body.stream) {
        async function* gen(): AsyncIterable<{
          readonly choices: ReadonlyArray<{
            readonly delta: { readonly content: string };
          }>;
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
    }
    const sdkClient: OpenAiSdkClient = {
      chat: {
        completions: {
          create: createCompletion,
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

  it('uses the request timeout override for SDK attempts', async () => {
    vi.useFakeTimers();
    const requestController = new AbortController();
    let attemptSignal: AbortSignal | undefined;
    function createWithTimeout(
      body: Parameters<OpenAiSdkClient['chat']['completions']['create']>[0] & { stream?: false },
      options?: { readonly signal?: AbortSignal },
    ): Promise<OpenAiSdkCompletionResponse>;
    function createWithTimeout(
      body: Parameters<OpenAiSdkClient['chat']['completions']['create']>[0] & { stream: true },
      options?: { readonly signal?: AbortSignal },
    ): Promise<AsyncIterable<never>>;
    async function createWithTimeout(
      body: { readonly stream?: boolean },
      options?: { readonly signal?: AbortSignal },
    ): Promise<OpenAiSdkCompletionResponse | AsyncIterable<never>> {
      if (body.stream === true) {
        return (async function* () {})();
      }
      attemptSignal = options?.signal;
      if (attemptSignal === undefined) {
        throw new Error('SDK attempt signal was not provided');
      }
      return new Promise<OpenAiSdkCompletionResponse>((_resolve, reject) => {
        attemptSignal?.addEventListener(
          'abort',
          () => reject(new ExternalGatewayError('SDK attempt aborted')),
          { once: true },
        );
      });
    }
    const provider = new OpenAIProvider({
      apiKey: 'test-key',
      timeoutMs: 60_000,
      sdkClient: {
        chat: {
          completions: {
            create: createWithTimeout,
          },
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
