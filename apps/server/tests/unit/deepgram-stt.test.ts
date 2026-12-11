import { describe, expect, it } from 'vitest';
import {
  DeepgramSttGateway,
  type SttSocket,
} from '../../src/infra/stt/deepgram-stt.js';
import type { SttTranscript } from '../../src/infra/stt/stt-gateway.js';

class FakeSttSocket implements SttSocket {
  public readonly sent: Array<string | Uint8Array> = [];
  public closed = false;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  public send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
  }

  public addEventListener(type: 'open', listener: () => void): void;
  public addEventListener(type: 'message', listener: (event: unknown) => void): void;
  public addEventListener(type: 'error', listener: (event: unknown) => void): void;
  public addEventListener(type: 'close', listener: () => void): void;
  public addEventListener(type: string, listener: (event: unknown) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  public emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe('DeepgramSttGateway', () => {
  it('opens a mu-law 8 kHz stream and maps Results frames to transcripts', async () => {
    const socket = new FakeSttSocket();
    let openedUrl = '';
    let openedProtocols: readonly string[] = [];
    const gateway = new DeepgramSttGateway({
      apiKey: 'stt-key',
      socketFactory: (url, protocols) => {
        openedUrl = url;
        openedProtocols = protocols;
        return socket;
      },
    });
    const transcripts: SttTranscript[] = [];
    const errors: Error[] = [];
    const stream = await gateway.openStream({
      onTranscript: (transcript) => { transcripts.push(transcript); },
      onError: (error) => { errors.push(error); },
    });

    expect(openedUrl).toContain('encoding=mulaw');
    expect(openedUrl).toContain('sample_rate=8000');
    expect(openedUrl).toContain('model=nova-3');
    expect(openedProtocols).toEqual(['token', 'stt-key']);

    stream.sendAudio(Buffer.from([1, 2, 3]));
    expect(socket.sent).toEqual([Buffer.from([1, 2, 3])]);

    socket.emit('message', {
      data: JSON.stringify({
        type: 'Results',
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: 'hello driver' }] },
      }),
    });
    expect(transcripts).toEqual([
      { text: 'hello driver', isFinal: true, speechFinal: true },
    ]);
    expect(errors).toEqual([]);
  });

  it('reports an error when the socket closes without a client close', async () => {
    const socket = new FakeSttSocket();
    const gateway = new DeepgramSttGateway({
      apiKey: 'stt-key',
      socketFactory: () => socket,
    });
    const errors: Error[] = [];
    await gateway.openStream({
      onTranscript: () => {},
      onError: (error) => { errors.push(error); },
    });

    socket.emit('close', undefined);
    expect(errors).toHaveLength(1);
  });

  it('does not report an error when the client closes the stream', async () => {
    const socket = new FakeSttSocket();
    const gateway = new DeepgramSttGateway({
      apiKey: 'stt-key',
      socketFactory: () => socket,
    });
    const errors: Error[] = [];
    const stream = await gateway.openStream({
      onTranscript: () => {},
      onError: (error) => { errors.push(error); },
    });

    await stream.close();
    socket.emit('close', undefined);
    expect(socket.closed).toBe(true);
    expect(errors).toEqual([]);
  });
});
