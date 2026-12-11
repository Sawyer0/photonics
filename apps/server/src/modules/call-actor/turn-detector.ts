import { decodeMuLawFrame, frameRmsEnergy } from '../../infra/audio/mu-law-codec.js';
import type { Clock } from '../../infra/clock.js';

export type TurnDetectorEvent =
  | { readonly type: 'speech_started' }
  | { readonly type: 'utterance_final' };

export interface TurnDetectorOptions {
  readonly clock: Clock;
  readonly minSpeechMs: number;
  readonly endSilenceMs: number;
  readonly energyThreshold: number;
}

/**
 * Energy VAD plus endpointing. Pure and clock-injected: callers feed mu-law
 * frames and advance the clock, so tests never sleep.
 */
export class TurnDetector {
  private readonly options: TurnDetectorOptions;
  private speaking = false;
  private speechStartedAtMs = 0;
  private lastVoiceAtMs = 0;

  public constructor(options: TurnDetectorOptions) {
    this.options = options;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public pushFrame(muLawFrame: Buffer): readonly TurnDetectorEvent[] {
    const nowMs = this.options.clock.nowMs();
    const energy = frameRmsEnergy(decodeMuLawFrame(muLawFrame));
    const voiced = energy >= this.options.energyThreshold;
    const events: TurnDetectorEvent[] = [];

    if (!this.speaking) {
      if (voiced) {
        this.speaking = true;
        this.speechStartedAtMs = nowMs;
        this.lastVoiceAtMs = nowMs;
        events.push({ type: 'speech_started' });
      }
      return events;
    }

    if (voiced) {
      this.lastVoiceAtMs = nowMs;
      return events;
    }

    if (nowMs - this.lastVoiceAtMs < this.options.endSilenceMs) {
      return events;
    }

    const speechMs = this.lastVoiceAtMs - this.speechStartedAtMs;
    this.speaking = false;
    if (speechMs >= this.options.minSpeechMs) {
      events.push({ type: 'utterance_final' });
    }
    return events;
  }
}
