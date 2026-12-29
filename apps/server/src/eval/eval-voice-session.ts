import type {
  CloseListener,
  CloseReason,
  DtmfListener,
  InterruptListener,
  SessionConfig,
  SessionSetup,
  SetupListener,
  SpeakerEventListener,
  SpeechChunk,
  TokensPlayedListener,
  TriageStreamChunk,
  UtteranceListener,
  VoiceSession,
} from '../modules/call-actor/voice-session.js';
import { parseTriageStreamChunk } from '../modules/call-actor/voice-session.js';

export interface SpokenSegment {
  readonly text: string;
  readonly interruptible: boolean;
  readonly preemptible: boolean;
}

/**
 * In-memory VoiceSession implementation for text-only CallActor evaluations.
 * Reassembles streaming speech chunks into complete spoken segments so eval
 * graders can inspect exact agent utterances without Twilio audio.
 */
export class EvalVoiceSession implements VoiceSession {
  public readonly spokenSegments: SpokenSegment[] = [];
  public readonly sentHints: string[][] = [];
  public readonly sentDigits: string[] = [];
  public ended = false;

  private pendingTokenBuffer = '';
  private pendingInterruptible = true;
  private pendingPreemptible = true;

  private readonly setupListeners: SetupListener[] = [];
  private readonly utteranceListeners: UtteranceListener[] = [];
  private readonly interruptListeners: InterruptListener[] = [];
  private readonly dtmfListeners: DtmfListener[] = [];
  private readonly speakerListeners: SpeakerEventListener[] = [];
  private readonly closeListeners: CloseListener[] = [];
  private readonly tokensPlayedListeners: TokensPlayedListener[] = [];

  public async speak(chunk: SpeechChunk): Promise<void> {
    if (this.pendingTokenBuffer.length === 0) {
      this.pendingInterruptible = chunk.interruptible;
      this.pendingPreemptible = chunk.preemptible;
    }
    this.pendingTokenBuffer += chunk.token;
    if (chunk.last) {
      const trimmed = this.pendingTokenBuffer.trim();
      if (trimmed.length > 0) {
        this.spokenSegments.push({
          text: trimmed,
          interruptible: this.pendingInterruptible,
          preemptible: this.pendingPreemptible,
        });
      }
      this.pendingTokenBuffer = '';
    }
  }

  public async sendHints(hints: readonly string[]): Promise<void> {
    this.sentHints.push([...hints]);
  }

  public async sendDigits(digits: string): Promise<void> {
    this.sentDigits.push(digits);
  }

  public async configureSession(_config: SessionConfig): Promise<void> {
    // No-op in text simulation.
  }

  public async end(): Promise<void> {
    this.ended = true;
  }

  public parseStreamChunk(raw: unknown): TriageStreamChunk {
    return parseTriageStreamChunk(raw);
  }

  public onSetup(listener: SetupListener): void {
    this.setupListeners.push(listener);
  }

  public onUtterance(listener: UtteranceListener): void {
    this.utteranceListeners.push(listener);
  }

  public onInterrupt(listener: InterruptListener): void {
    this.interruptListeners.push(listener);
  }

  public onDtmf(listener: DtmfListener): void {
    this.dtmfListeners.push(listener);
  }

  public onSpeakerEvent(listener: SpeakerEventListener): void {
    this.speakerListeners.push(listener);
  }

  public onClose(listener: CloseListener): void {
    this.closeListeners.push(listener);
  }

  public onTokensPlayed(listener: TokensPlayedListener): void {
    this.tokensPlayedListeners.push(listener);
  }

  public emitSetup(setup: SessionSetup): void {
    for (const listener of this.setupListeners) {
      listener(setup);
    }
  }

  public async emitUtterance(text: string): Promise<void> {
    for (const listener of [...this.utteranceListeners]) {
      await listener(text);
    }
  }

  public emitInterrupt(heard: string): void {
    for (const listener of this.interruptListeners) {
      listener(heard);
    }
  }

  public emitTokensPlayed(): void {
    for (const listener of this.tokensPlayedListeners) {
      listener();
    }
  }

  public emitClose(reason: CloseReason = {}): void {
    for (const listener of this.closeListeners) {
      listener(reason);
    }
  }

  public flushPendingSpeech(): void {
    const trimmed = this.pendingTokenBuffer.trim();
    if (trimmed.length > 0) {
      this.spokenSegments.push({
        text: trimmed,
        interruptible: this.pendingInterruptible,
        preemptible: this.pendingPreemptible,
      });
      this.pendingTokenBuffer = '';
    }
  }
}
