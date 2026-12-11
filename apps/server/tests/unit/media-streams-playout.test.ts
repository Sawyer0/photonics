import { describe, expect, it } from 'vitest';
import { MU_LAW_BYTES_PER_20MS } from '../../src/infra/audio/mu-law-frame-packer.js';
import {
  type TtsGateway,
  type TtsSynthesisRequest,
} from '../../src/infra/tts/tts-gateway.js';
import { MediaStreamsPlayout } from '../../src/modules/call-actor/media-streams-playout.js';
import type { MediaStreamOutboundFrame } from '../../src/modules/call-actor/media-streams-protocol.js';

const tick = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setImmediate(resolve); });
};

class HangingTts implements TtsGateway {
  public readonly signals: AbortSignal[] = [];
  private release: (() => void) | undefined;

  public async *synthesize(request: TtsSynthesisRequest): AsyncIterable<Buffer> {
    if (request.signal !== undefined) {
      this.signals.push(request.signal);
    }
    yield Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x11);
    await new Promise<void>((resolve) => {
      this.release = resolve;
      request.signal?.addEventListener('abort', () => { resolve(); });
    });
    if (request.signal?.aborted !== true) {
      yield Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x22);
    }
  }

  public finish(): void {
    this.release?.();
  }
}

class SingleChunkTts implements TtsGateway {
  public async *synthesize(): AsyncIterable<Buffer> {
    yield Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x11);
  }
}

function makePlayout(tts: TtsGateway): {
  readonly frames: MediaStreamOutboundFrame[];
  readonly playout: MediaStreamsPlayout;
  readonly speaking: boolean[];
} {
  const frames: MediaStreamOutboundFrame[] = [];
  const speaking: boolean[] = [];
  const playout = new MediaStreamsPlayout({
    streamSid: 'MZ1',
    tts,
    sendFrame: (frame) => { frames.push(frame); },
    onError: (error) => { throw error; },
    onAgentSpeaking: (value) => { speaking.push(value); },
  });
  return { frames, playout, speaking };
}

describe('MediaStreamsPlayout', () => {
  it('frames TTS output into 20 ms media messages and sends a mark', async () => {
    const { frames, playout, speaking } = makePlayout(new SingleChunkTts());
    await playout.speak('Hello there');

    expect(frames).toEqual([
      {
        event: 'media',
        streamSid: 'MZ1',
        media: {
          payload: Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x11).toString('base64'),
          sequenceNumber: 0,
        },
      },
      { event: 'mark', streamSid: 'MZ1', mark: { name: 'utt-0' } },
    ]);
    expect(speaking).toEqual([true]);
    expect(playout.handleMark('utt-0')).toBe('Hello there');
    expect(speaking).toEqual([true, false]);
  });

  it('increments sequence numbers across utterances', async () => {
    const { frames, playout } = makePlayout(new SingleChunkTts());
    await playout.speak('One');
    await playout.speak('Two');

    const sequenceNumbers = frames
      .filter((frame) => frame.event === 'media')
      .map((frame) => (frame.event === 'media' ? frame.media.sequenceNumber : -1));
    expect(sequenceNumbers).toEqual([0, 1]);
  });

  it('clears the buffer and aborts TTS on barge-in', async () => {
    const tts = new HangingTts();
    const { frames, playout, speaking } = makePlayout(tts);
    const speakingPromise = playout.speak('Long answer');
    await tick();

    const heard = playout.interrupt();
    expect(heard).toBe('');
    expect(tts.signals[0]?.aborted).toBe(true);
    expect(frames.map((frame) => frame.event)).toEqual(['media', 'clear']);
    expect(speaking).toEqual([true, false]);
    expect(playout.isPlaying()).toBe(false);

    tts.finish();
    await speakingPromise;
    expect(frames.some((frame) => frame.event === 'mark')).toBe(false);
  });
});
