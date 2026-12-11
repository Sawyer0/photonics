import { describe, expect, it } from 'vitest';
import {
  DeepgramTtsGateway,
  type TtsFetch,
  type TtsFetchInit,
  type TtsFetchResponse,
} from '../../src/infra/tts/deepgram-tts.js';

function responseFrom(chunks: readonly Uint8Array[], ok = true, status = 200): TtsFetchResponse {
  let index = 0;
  return {
    ok,
    status,
    body: {
      getReader: () => ({
        read: async () => {
          const value = chunks[index];
          index += 1;
          return value === undefined ? { done: true } : { done: false, value };
        },
        cancel: async () => {},
      }),
    },
  };
}

describe('DeepgramTtsGateway', () => {
  it('requests mu-law 8 kHz audio and yields the response chunks', async () => {
    const calls: Array<{ url: string; init: TtsFetchInit }> = [];
    const fetch: TtsFetch = async (url, init) => {
      calls.push({ url, init });
      return responseFrom([new Uint8Array([1, 2]), new Uint8Array([3])]);
    };
    const gateway = new DeepgramTtsGateway({ apiKey: 'tts-key', fetch });

    const chunks: Buffer[] = [];
    for await (const chunk of gateway.synthesize({ text: 'Hello' })) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([Buffer.from([1, 2]), Buffer.from([3])]);
    const call = calls[0];
    expect(call?.url).toContain('encoding=mulaw');
    expect(call?.url).toContain('sample_rate=8000');
    expect(call?.init.headers['Authorization']).toBe('Token tts-key');
    expect(call?.init.body).toBe(JSON.stringify({ text: 'Hello' }));
  });

  it('fails closed when the provider rejects the request', async () => {
    const fetch: TtsFetch = async () => responseFrom([], false, 429);
    const gateway = new DeepgramTtsGateway({ apiKey: 'tts-key', fetch });

    await expect(async () => {
      for await (const _chunk of gateway.synthesize({ text: 'Hello' })) {
        // drain
      }
    }).rejects.toThrow(/Deepgram TTS request failed/u);
  });
});
