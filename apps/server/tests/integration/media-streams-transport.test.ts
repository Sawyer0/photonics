import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import { createLogger } from '../../src/infra/logger.js';
import {
  MU_LAW_BYTES_PER_20MS,
} from '../../src/infra/audio/mu-law-frame-packer.js';
import { MediaStreamsTransport } from '../../src/modules/call-actor/media-streams-transport.js';
import type {
  MediaStreamOutboundFrame,
} from '../../src/modules/call-actor/media-streams-protocol.js';
import { TurnDetector } from '../../src/modules/call-actor/turn-detector.js';
import type {
  SttGateway,
  SttStream,
  SttStreamListeners,
  SttTranscript,
} from '../../src/infra/stt/stt-gateway.js';
import type { TtsGateway } from '../../src/infra/tts/tts-gateway.js';

const VOICED_FRAME = Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x00);
const SILENCE_FRAME = Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0xff);

class FakeSttStream implements SttStream {
  public readonly audio: Buffer[] = [];
  public readonly listeners: SttStreamListeners;

  public constructor(listeners: SttStreamListeners) {
    this.listeners = listeners;
  }

  public sendAudio(muLawFrame: Buffer): void {
    this.audio.push(muLawFrame);
  }

  public async close(): Promise<void> {}
}

class FakeSttGateway implements SttGateway {
  public stream: FakeSttStream | undefined;

  public async openStream(listeners: SttStreamListeners): Promise<SttStream> {
    this.stream = new FakeSttStream(listeners);
    return this.stream;
  }

  public emit(transcript: SttTranscript): void {
    this.stream?.listeners.onTranscript(transcript);
  }
}

class FakeTtsGateway implements TtsGateway {
  public async *synthesize(): AsyncIterable<Buffer> {
    yield Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x11);
  }
}

interface Harness {
  readonly transport: MediaStreamsTransport;
  readonly stt: FakeSttGateway;
  readonly frames: MediaStreamOutboundFrame[];
  readonly clock: FakeClock;
}

async function makeHarness(): Promise<Harness> {
  const clock = new FakeClock();
  const stt = new FakeSttGateway();
  const frames: MediaStreamOutboundFrame[] = [];
  const transport = new MediaStreamsTransport({
    streamSid: 'MZ1',
    sendFrame: (frame) => { frames.push(frame); },
    closeSocket: () => {},
    stt,
    tts: new FakeTtsGateway(),
    turnDetector: new TurnDetector({
      clock,
      minSpeechMs: 20,
      endSilenceMs: 40,
      energyThreshold: 500,
    }),
    logger: createLogger('silent'),
    correlation: () => ({ campaign_id: 'camp-1', target_call_id: 'camp-1:t1' }),
  });
  await Promise.resolve();
  return { transport, stt, frames, clock };
}

describe('MediaStreamsTransport', () => {
  it('delivers one finalized utterance and emits audio plus a mark', async () => {
    const harness = await makeHarness();
    const utterances: string[] = [];
    harness.transport.onUtterance((text) => { utterances.push(text); });

    const payload = VOICED_FRAME.toString('base64');
    await harness.transport.receiveMedia(payload);
    harness.clock.advanceByMs(20);
    await harness.transport.receiveMedia(payload);
    harness.clock.advanceByMs(20);
    await harness.transport.receiveMedia(payload);
    harness.clock.advanceByMs(60);
    await harness.transport.receiveMedia(SILENCE_FRAME.toString('base64'));

    harness.stt.emit({ text: 'I need a quote', isFinal: true, speechFinal: true });
    await Promise.resolve();

    expect(utterances).toEqual(['I need a quote']);
    expect(harness.stt.stream?.audio).toHaveLength(4);

    await harness.transport.speak({
      token: 'Sure, one moment.',
      last: true,
      interruptible: true,
      preemptible: true,
    });

    expect(harness.frames.map((frame) => frame.event)).toEqual(['media', 'mark']);
  });

  it('clears outbound audio when the caller barges in during playback', async () => {
    const harness = await makeHarness();
    const interrupts: string[] = [];
    harness.transport.onInterrupt((heard) => { interrupts.push(heard); });

    await harness.transport.speak({
      token: 'This is a long answer',
      last: true,
      interruptible: true,
      preemptible: true,
    });
    expect(harness.frames.some((frame) => frame.event === 'mark')).toBe(true);

    await harness.transport.receiveMedia(VOICED_FRAME.toString('base64'));

    expect(harness.frames[harness.frames.length - 1]).toEqual({
      event: 'clear',
      streamSid: 'MZ1',
    });
    expect(interrupts).toEqual(['']);
  });
});
