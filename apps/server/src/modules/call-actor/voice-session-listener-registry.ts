import type {
  CloseListener,
  CloseReason,
  DtmfListener,
  InterruptListener,
  SessionSetup,
  SetupListener,
  SpeakerEventListener,
  TokensPlayedListener,
  UtteranceListener,
} from './voice-session.js';

/**
 * Owns a transport's `VoiceSession` listener fan-out. Setup and close are
 * replayed to late subscribers so actors created mid-call see current state.
 */
export class VoiceSessionListenerRegistry {
  private setup: SessionSetup | undefined;
  private closeReason: CloseReason | undefined;
  private readonly setupListeners: SetupListener[] = [];
  private readonly utteranceListeners: UtteranceListener[] = [];
  private readonly interruptListeners: InterruptListener[] = [];
  private readonly dtmfListeners: DtmfListener[] = [];
  private readonly speakerListeners: SpeakerEventListener[] = [];
  private readonly closeListeners: CloseListener[] = [];
  private readonly tokensPlayedListeners: TokensPlayedListener[] = [];

  public publishSetup(setup: SessionSetup): void {
    this.setup = setup;
    for (const listener of [...this.setupListeners]) {
      listener(setup);
    }
  }

  public publishClose(reason: CloseReason): void {
    this.closeReason = reason;
    for (const listener of [...this.closeListeners]) {
      listener(reason);
    }
  }

  public hasClosed(): boolean {
    return this.closeReason !== undefined;
  }

  public onSetup(listener: SetupListener): void {
    if (this.setup !== undefined) {
      listener(this.setup);
      return;
    }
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
    if (this.closeReason !== undefined) {
      listener(this.closeReason);
      return;
    }
    this.closeListeners.push(listener);
  }

  public onTokensPlayed(listener: TokensPlayedListener): void {
    this.tokensPlayedListeners.push(listener);
  }

  public utteranceSnapshot(): readonly UtteranceListener[] {
    return [...this.utteranceListeners];
  }

  public interruptSnapshot(): readonly InterruptListener[] {
    return [...this.interruptListeners];
  }

  public dtmfSnapshot(): readonly DtmfListener[] {
    return [...this.dtmfListeners];
  }

  public speakerSnapshot(): readonly SpeakerEventListener[] {
    return [...this.speakerListeners];
  }

  public tokensPlayedSnapshot(): readonly TokensPlayedListener[] {
    return [...this.tokensPlayedListeners];
  }
}
