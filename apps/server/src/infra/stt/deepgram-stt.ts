import { z } from 'zod';
import { ConfigError, ExternalGatewayError } from '../errors.js';
import type { SttGateway, SttStream, SttStreamListeners } from './stt-gateway.js';

export interface SttSocket {
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: unknown) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
}

export type SttSocketFactory = (url: string, protocols: readonly string[]) => SttSocket;

interface SttSocketConstructor {
  new (url: string, protocols?: string | string[]): SttSocket;
}

function isSttSocketConstructor(value: unknown): value is SttSocketConstructor {
  return typeof value === 'function';
}

/** Resolves Node's global WebSocket without importing a DOM lib. */
export function resolveGlobalSttSocketFactory(): SttSocketFactory {
  const candidate: unknown = Reflect.get(globalThis, 'WebSocket');
  if (!isSttSocketConstructor(candidate)) {
    throw new ConfigError('Global WebSocket is unavailable; Node 22+ is required');
  }
  return (url, protocols) => new candidate(url, [...protocols]);
}

const DeepgramMessageSchema = z.object({
  type: z.string(),
  is_final: z.boolean().optional(),
  speech_final: z.boolean().optional(),
  channel: z
    .object({
      alternatives: z
        .array(z.object({ transcript: z.string() }))
        .min(1)
        .optional(),
    })
    .optional(),
});

function readSocketMessage(event: unknown): string | undefined {
  if (typeof event !== 'object' || event === null) {
    return undefined;
  }
  const data = Reflect.get(event, 'data');
  return typeof data === 'string' ? data : undefined;
}

export interface DeepgramSttOptions {
  readonly apiKey: string;
  readonly socketFactory: SttSocketFactory;
  readonly model?: string;
  readonly endpoint?: string;
  readonly sampleRateHertz?: number;
}

const DEFAULT_DEEPGRAM_STT_ENDPOINT = 'wss://api.deepgram.com/v1/listen';
const DEFAULT_DEEPGRAM_STT_MODEL = 'nova-3';

class DeepgramSttStream implements SttStream {
  private readonly socket: SttSocket;
  private closed = false;

  public constructor(socket: SttSocket) {
    this.socket = socket;
  }

  public sendAudio(muLawFrame: Buffer): void {
    if (this.closed) {
      return;
    }
    this.socket.send(muLawFrame);
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.socket.close();
  }
}

/** Deepgram streaming STT adapter (mu-law, 8 kHz, interim plus final). */
export class DeepgramSttGateway implements SttGateway {
  private readonly options: DeepgramSttOptions;

  public constructor(options: DeepgramSttOptions) {
    this.options = options;
  }

  public async openStream(listeners: SttStreamListeners): Promise<SttStream> {
    const url = new URL(this.options.endpoint ?? DEFAULT_DEEPGRAM_STT_ENDPOINT);
    url.searchParams.set('model', this.options.model ?? DEFAULT_DEEPGRAM_STT_MODEL);
    url.searchParams.set('encoding', 'mulaw');
    url.searchParams.set('sample_rate', String(this.options.sampleRateHertz ?? 8000));
    url.searchParams.set('channels', '1');
    url.searchParams.set('interim_results', 'true');
    url.searchParams.set('punctuate', 'true');
    url.searchParams.set('smart_format', 'true');

    const socket = this.options.socketFactory(url.toString(), ['token', this.options.apiKey]);
    const stream = new DeepgramSttStream(socket);
    let clientClosed = false;

    socket.addEventListener('message', (event) => {
      const raw = readSocketMessage(event);
      if (raw === undefined) {
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch (error: unknown) {
        listeners.onError(
          new ExternalGatewayError('Deepgram STT sent invalid JSON', undefined, error),
        );
        return;
      }
      const parsed = DeepgramMessageSchema.safeParse(payload);
      if (!parsed.success || parsed.data.type !== 'Results') {
        return;
      }
      const transcript = parsed.data.channel?.alternatives?.[0]?.transcript ?? '';
      if (transcript.length === 0) {
        return;
      }
      listeners.onTranscript({
        text: transcript,
        isFinal: parsed.data.is_final ?? false,
        speechFinal: parsed.data.speech_final ?? false,
      });
    });
    socket.addEventListener('error', () => {
      listeners.onError(new ExternalGatewayError('Deepgram STT socket error'));
    });
    socket.addEventListener('close', () => {
      if (!clientClosed) {
        listeners.onError(new ExternalGatewayError('Deepgram STT socket closed'));
      }
    });

    const originalClose = stream.close.bind(stream);
    return {
      sendAudio: (frame) => { stream.sendAudio(frame); },
      close: async () => {
        clientClosed = true;
        await originalClose();
      },
    };
  }
}
