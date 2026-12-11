import type {
  CloseListener,
  CloseReason,
  DtmfListener,
  InterruptListener,
  SessionConfig,
  SessionSetup,
  SetupListener,
  SpeakerEvent,
  SpeakerEventListener,
  SpeechChunk,
  TokensPlayedListener,
  TriageStreamChunk,
  UtteranceListener,
  VoiceSession,
} from '../../src/modules/call-actor/voice-session.js';
import { parseTriageStreamChunk } from '../../src/modules/call-actor/voice-session.js';

export type ScriptedOutbound =
  | {
      readonly type: 'text';
      readonly token: string;
      readonly last: boolean;
      readonly interruptible: boolean;
      readonly preemptible: boolean;
    }
  | { readonly type: 'hints'; readonly hints: string }
  | { readonly type: 'sendDigits'; readonly digits: string }
  | { readonly type: 'config'; readonly session: SessionConfig }
  | { readonly type: 'end' };

/** In-memory `VoiceSession` used to drive `CallActor` without a transport. */
export class ScriptedVoiceSession implements VoiceSession {
  public readonly frames: ScriptedOutbound[] = [];
  private readonly setupListeners: SetupListener[] = [];
  private readonly utteranceListeners: UtteranceListener[] = [];
  private readonly interruptListeners: InterruptListener[] = [];
  private readonly dtmfListeners: DtmfListener[] = [];
  private readonly speakerListeners: SpeakerEventListener[] = [];
  private readonly closeListeners: CloseListener[] = [];
  private readonly tokensPlayedListeners: TokensPlayedListener[] = [];

  public async speak(chunk: SpeechChunk): Promise<void> {
    this.frames.push({ type: 'text', ...chunk });
  }

  public async sendHints(hints: readonly string[]): Promise<void> {
    this.frames.push({ type: 'hints', hints: hints.join(',') });
  }

  public async sendDigits(digits: string): Promise<void> {
    this.frames.push({ type: 'sendDigits', digits });
  }

  public async configureSession(config: SessionConfig): Promise<void> {
    this.frames.push({ type: 'config', session: config });
  }

  public async end(): Promise<void> {
    this.frames.push({ type: 'end' });
  }

  public parseStreamChunk(raw: unknown): TriageStreamChunk {
    return parseTriageStreamChunk(raw);
  }

  public onSetup(listener: SetupListener): void { this.setupListeners.push(listener); }
  public onUtterance(listener: UtteranceListener): void {
    this.utteranceListeners.push(listener);
  }
  public onInterrupt(listener: InterruptListener): void {
    this.interruptListeners.push(listener);
  }
  public onDtmf(listener: DtmfListener): void { this.dtmfListeners.push(listener); }
  public onSpeakerEvent(listener: SpeakerEventListener): void {
    this.speakerListeners.push(listener);
  }
  public onClose(listener: CloseListener): void { this.closeListeners.push(listener); }
  public onTokensPlayed(listener: TokensPlayedListener): void {
    this.tokensPlayedListeners.push(listener);
  }

  public emitSetup(setup: SessionSetup): void {
    for (const listener of this.setupListeners) { listener(setup); }
  }

  public async emitUtterance(text: string): Promise<void> {
    for (const listener of [...this.utteranceListeners]) { await listener(text); }
  }

  public emitInterrupt(heard: string): void {
    for (const listener of this.interruptListeners) { listener(heard); }
  }

  public async emitDtmf(digit: string): Promise<void> {
    for (const listener of [...this.dtmfListeners]) { await listener(digit); }
  }

  public emitSpeakerEvent(event: SpeakerEvent): void {
    for (const listener of this.speakerListeners) { listener(event); }
  }

  public emitTokensPlayed(): void {
    for (const listener of this.tokensPlayedListeners) { listener(); }
  }

  public emitClose(reason: CloseReason = {}): void {
    for (const listener of this.closeListeners) { listener(reason); }
  }
}
