import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import { MU_LAW_BYTES_PER_20MS } from '../../src/infra/audio/mu-law-frame-packer.js';
import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
} from '../../src/infra/llm/llm-gateway.js';
import { createLogger } from '../../src/infra/logger.js';
import type {
  SttGateway,
  SttStream,
  SttStreamListeners,
  SttTranscript,
} from '../../src/infra/stt/stt-gateway.js';
import type { TtsGateway } from '../../src/infra/tts/tts-gateway.js';
import { InboundTriageActor } from '../../src/modules/call-actor/inbound-triage-actor.js';
import type { InboundTriagePort } from '../../src/modules/call-actor/inbound-triage-port.js';
import type {
  MediaStreamOutboundFrame,
} from '../../src/modules/call-actor/media-streams-protocol.js';
import { MediaStreamsTransport } from '../../src/modules/call-actor/media-streams-transport.js';
import { TurnDetector } from '../../src/modules/call-actor/turn-detector.js';

const VOICED_FRAME = Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x00);

const tick = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setImmediate(resolve); });
};

class FakeSttStream implements SttStream {
  public readonly listeners: SttStreamListeners;

  public constructor(listeners: SttStreamListeners) {
    this.listeners = listeners;
  }

  public sendAudio(): void {}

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

class ReplyingLlm implements LlmGateway {
  public async generateStructuredJson<TOutput>(): Promise<TOutput> {
    throw new Error('Not used in triage media test');
  }

  public async *streamChat(_request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    yield { text: 'Sure thing.', done: false };
    yield { text: '', done: true };
  }
}

function makePort(): InboundTriagePort {
  return {
    resolveCallerProfile: async () => ({
      kind: 'UNKNOWN',
      displayName: 'New driver',
      carrier: null,
      loadId: null,
      lane: null,
    }),
    recoverCallback: async () => ({ kind: 'NONE', candidates: [] }),
    verifyCampaignPin: async () => ({ verified: false, locked: false }),
    getAuthorizedSwarmStatus: async () => null,
    resolveHitlVoice: async () => ({ resolved: false, reason: 'NO_ANSWER' }),
    startVoiceLaunch: async () => ({ accepted: false, reason: 'not configured' }),
  };
}

describe('triage over Media Streams', () => {
  it('speaks the greeting, hears an utterance, and answers with media plus marks', async () => {
    const clock = new FakeClock();
    const stt = new FakeSttGateway();
    const frames: MediaStreamOutboundFrame[] = [];
    const transport = new MediaStreamsTransport({
      streamSid: 'MZ1',
      sessionId: 'CA1',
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
      correlation: () => ({ call_sid: 'CA1' }),
    });
    const actor = new InboundTriageActor({
      mode: 'INBOUND_TRIAGE',
      callerNumber: '+15551112222',
      twilioNumber: '+15559990000',
      clock,
      llm: new ReplyingLlm(),
      logger: createLogger('silent'),
      port: makePort(),
      session: transport,
    });

    await transport.start('initial');
    await tick();

    expect(actor.getSessionId()).toBe('CA1');
    const greetingMark = frames.find(
      (frame) => frame.event === 'mark' && frame.mark.name === 'utt-0',
    );
    expect(greetingMark).toBeDefined();
    transport.receiveMark('utt-0');

    await transport.receiveMedia(VOICED_FRAME.toString('base64'));
    stt.emit({ text: 'hello', isFinal: true, speechFinal: true });
    await tick();

    const events = frames.map((frame) => frame.event);
    expect(events.filter((event) => event === 'mark')).toHaveLength(2);
    expect(events).not.toContain('clear');
    const replyMark = frames.find(
      (frame) => frame.event === 'mark' && frame.mark.name === 'utt-1',
    );
    expect(replyMark).toBeDefined();
    expect(frames.filter((frame) => frame.event === 'media').length).toBeGreaterThanOrEqual(2);
  });
});
