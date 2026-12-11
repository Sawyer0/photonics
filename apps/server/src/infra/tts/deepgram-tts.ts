import { ConfigError, ExternalGatewayError } from '../errors.js';
import type { TtsGateway, TtsSynthesisRequest } from './tts-gateway.js';

export interface TtsStreamReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  cancel(): Promise<void>;
}

export interface TtsReadableStream {
  getReader(): TtsStreamReader;
}

export interface TtsFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: TtsReadableStream | null;
}

export interface TtsFetchInit {
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal?: AbortSignal;
}

export type TtsFetch = (url: string, init: TtsFetchInit) => Promise<TtsFetchResponse>;

function isTtsFetch(value: unknown): value is TtsFetch {
  return typeof value === 'function';
}

/** Resolves the global fetch without importing a DOM lib. */
export function resolveGlobalTtsFetch(): TtsFetch {
  const candidate: unknown = Reflect.get(globalThis, 'fetch');
  if (!isTtsFetch(candidate)) {
    throw new ConfigError('Global fetch is unavailable; Node 22+ is required');
  }
  return candidate;
}

export interface DeepgramTtsOptions {
  readonly apiKey: string;
  readonly fetch: TtsFetch;
  readonly model?: string;
  readonly endpoint?: string;
  readonly sampleRateHertz?: number;
}

const DEFAULT_DEEPGRAM_TTS_ENDPOINT = 'https://api.deepgram.com/v1/speak';
const DEFAULT_DEEPGRAM_TTS_MODEL = 'aura-2-thalia-en';

/** Deepgram Aura TTS adapter returning mu-law at 8 kHz (no resampling). */
export class DeepgramTtsGateway implements TtsGateway {
  private readonly options: DeepgramTtsOptions;

  public constructor(options: DeepgramTtsOptions) {
    this.options = options;
  }

  public async *synthesize(request: TtsSynthesisRequest): AsyncIterable<Buffer> {
    const url = new URL(this.options.endpoint ?? DEFAULT_DEEPGRAM_TTS_ENDPOINT);
    url.searchParams.set('model', this.options.model ?? DEFAULT_DEEPGRAM_TTS_MODEL);
    url.searchParams.set('encoding', 'mulaw');
    url.searchParams.set('sample_rate', String(this.options.sampleRateHertz ?? 8000));

    const response = await this.options.fetch(url.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Token ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: request.text }),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });

    if (!response.ok || response.body === null) {
      throw new ExternalGatewayError('Deepgram TTS request failed', {
        status: response.status,
      });
    }

    const reader = response.body.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          return;
        }
        if (chunk.value !== undefined && chunk.value.length > 0) {
          yield Buffer.from(chunk.value);
        }
      }
    } finally {
      await reader.cancel();
    }
  }
}
