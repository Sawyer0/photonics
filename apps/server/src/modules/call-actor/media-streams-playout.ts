import { MuLawFramePacker } from '../../infra/audio/mu-law-frame-packer.js';
import type { TtsGateway } from '../../infra/tts/tts-gateway.js';
import type { MediaStreamOutboundFrame } from './media-streams-protocol.js';

interface PlayoutMark {
  readonly name: string;
  readonly text: string;
  played: boolean;
}

export interface MediaStreamsPlayoutOptions {
  readonly streamSid: string;
  readonly tts: TtsGateway;
  readonly sendFrame: (frame: MediaStreamOutboundFrame) => void;
  readonly onError: (error: unknown) => void;
  readonly onAgentSpeaking: (speaking: boolean) => void;
}

/**
 * Owns outbound audio: TTS synthesis, 20 ms mu-law framing, sequence numbers,
 * marks, and barge-in clearing. It never touches the socket directly.
 */
export class MediaStreamsPlayout {
  private readonly options: MediaStreamsPlayoutOptions;
  private readonly marks: PlayoutMark[] = [];
  private sequenceNumber = 0;
  private markCounter = 0;
  private inFlight: AbortController | undefined;

  public constructor(options: MediaStreamsPlayoutOptions) {
    this.options = options;
  }

  public isPlaying(): boolean {
    return this.inFlight !== undefined || this.marks.some((mark) => !mark.played);
  }

  public async speak(text: string): Promise<void> {
    const controller = new AbortController();
    this.inFlight = controller;
    const markName = `utt-${this.markCounter}`;
    this.markCounter += 1;
    this.marks.push({ name: markName, text, played: false });
    this.options.onAgentSpeaking(true);
    const packer = new MuLawFramePacker();
    try {
      for await (const chunk of this.options.tts.synthesize({
        text,
        signal: controller.signal,
      })) {
        if (controller.signal.aborted) {
          return;
        }
        this.writeFrames(packer.push(chunk));
      }
      const tail = packer.flush();
      if (tail !== undefined && !controller.signal.aborted) {
        this.writeFrames([tail]);
      }
      if (!controller.signal.aborted) {
        this.options.sendFrame({
          event: 'mark',
          streamSid: this.options.streamSid,
          mark: { name: markName },
        });
      }
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        this.options.onError(error);
      }
    } finally {
      if (this.inFlight === controller) {
        this.inFlight = undefined;
      }
    }
  }

  /** Records a played mark and returns its utterance text, if known. */
  public handleMark(name: string): string | undefined {
    const mark = this.marks.find((entry) => entry.name === name);
    if (mark === undefined) {
      return undefined;
    }
    mark.played = true;
    if (this.marks.every((entry) => entry.played)) {
      this.options.onAgentSpeaking(false);
    }
    return mark.text;
  }

  /** Clears Twilio's buffer, aborts TTS, and returns what the caller heard. */
  public interrupt(): string | undefined {
    if (!this.isPlaying()) {
      return undefined;
    }
    this.options.sendFrame({ event: 'clear', streamSid: this.options.streamSid });
    this.inFlight?.abort();
    this.inFlight = undefined;
    this.options.onAgentSpeaking(false);
    const heard = this.marks
      .filter((mark) => mark.played)
      .map((mark) => mark.text)
      .join(' ');
    this.marks.length = 0;
    return heard;
  }

  private writeFrames(frames: readonly Buffer[]): void {
    for (const frame of frames) {
      this.options.sendFrame({
        event: 'media',
        streamSid: this.options.streamSid,
        media: {
          payload: frame.toString('base64'),
          sequenceNumber: this.sequenceNumber,
        },
      });
      this.sequenceNumber += 1;
    }
  }
}
