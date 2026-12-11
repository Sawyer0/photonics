import type { Logger } from '../../infra/logger.js';
import {
  isKnownRelayErrorCode,
  isTokensPlayedInfoFrame,
  parseIncomingRelayFrame,
  serializeOutgoingRelayFrame,
  type RelayIncomingFrame,
  type RelayOutgoingFrame,
} from './relay-protocol.js';
import {
  CloseReasonSchema,
  SessionConfigSchema,
  SessionSetupSchema,
  SpeakerEventSchema,
  SpeechChunkSchema,
  parseTriageStreamChunk,
  type CloseListener,
  type CloseReason,
  type DtmfListener,
  type InterruptListener,
  type SessionConfig,
  type SessionSetup,
  type SetupListener,
  type SpeakerEvent,
  type SpeakerEventListener,
  type SpeechChunk,
  type TokensPlayedListener,
  type TriageStreamChunk,
  type UtteranceListener,
  type VoiceSession,
} from './voice-session.js';

export interface ConversationRelayTransportOptions {
  readonly sendFrame: (serializedFrame: string) => void;
  readonly logger: Logger;
  readonly correlation: () => Record<string, string | undefined>;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled ConversationRelay frame: ${JSON.stringify(value)}`);
}

/**
 * ConversationRelay adapter for the `VoiceSession` port. It is the only place
 * that knows about Relay frames: inbound frames are Zod-validated and fanned
 * out to listeners, outbound operations are validated and serialized.
 */
export class ConversationRelayTransport implements VoiceSession {
  private readonly options: ConversationRelayTransportOptions;
  private readonly setupListeners: SetupListener[] = [];
  private readonly utteranceListeners: UtteranceListener[] = [];
  private readonly interruptListeners: InterruptListener[] = [];
  private readonly dtmfListeners: DtmfListener[] = [];
  private readonly speakerListeners: SpeakerEventListener[] = [];
  private readonly closeListeners: CloseListener[] = [];
  private readonly tokensPlayedListeners: TokensPlayedListener[] = [];
  private setup: SessionSetup | undefined;
  private closeReason: CloseReason | undefined;

  public constructor(options: ConversationRelayTransportOptions) {
    this.options = options;
  }

  public getRelaySessionId(): string | undefined {
    return this.setup?.sessionId;
  }

  /** Parses and dispatches one inbound frame. Throws on malformed frames. */
  public async receive(raw: unknown): Promise<void> {
    const frame: RelayIncomingFrame = parseIncomingRelayFrame(raw);
    switch (frame.type) {
      case 'setup': {
        const setup = SessionSetupSchema.parse({
          sessionId: frame.sessionId,
          ...(frame.connectionType !== undefined
            ? { connectionType: frame.connectionType }
            : {}),
        });
        this.setup = setup;
        for (const listener of [...this.setupListeners]) {
          listener(setup);
        }
        return;
      }
      case 'prompt':
        for (const listener of [...this.utteranceListeners]) {
          await listener(frame.voicePrompt);
        }
        return;
      case 'interrupt':
        for (const listener of [...this.interruptListeners]) {
          listener(frame.utteranceUntilInterrupt);
        }
        return;
      case 'dtmf':
        for (const listener of [...this.dtmfListeners]) {
          await listener(frame.digit);
        }
        return;
      case 'speaker-events': {
        const event: SpeakerEvent = SpeakerEventSchema.parse({
          ...(frame.event !== undefined ? { event: frame.event } : {}),
          ...(frame.speaker !== undefined ? { speaker: frame.speaker } : {}),
          ...(frame.status !== undefined ? { status: frame.status } : {}),
        });
        for (const listener of [...this.speakerListeners]) {
          listener(event);
        }
        return;
      }
      case 'info':
        if (isTokensPlayedInfoFrame(frame)) {
          for (const listener of [...this.tokensPlayedListeners]) {
            listener();
          }
        }
        this.options.logger.debug(
          { ...this.options.correlation(), event: 'relay_info', name: frame.name },
          'ConversationRelay info frame',
        );
        return;
      case 'error':
        this.options.logger.warn(
          {
            ...this.options.correlation(),
            event: 'relay_error',
            code: frame.code,
            known_code: isKnownRelayErrorCode(frame.code),
            description: frame.description,
          },
          'ConversationRelay error frame',
        );
        return;
      default:
        assertNever(frame);
    }
  }

  /** Reports a socket close to the port so the actor can release resources. */
  public notifyClosed(reason: CloseReason): void {
    const parsed = CloseReasonSchema.parse(reason);
    if (this.closeReason !== undefined) {
      return;
    }
    this.closeReason = parsed;
    for (const listener of [...this.closeListeners]) {
      listener(parsed);
    }
  }

  public async speak(chunk: SpeechChunk): Promise<void> {
    const parsed = SpeechChunkSchema.parse(chunk);
    this.emit({ type: 'text', ...parsed });
  }

  public async sendHints(hints: readonly string[]): Promise<void> {
    this.emit({ type: 'hints', hints: hints.join(',') });
  }

  public async sendDigits(digits: string): Promise<void> {
    this.emit({ type: 'sendDigits', digits });
  }

  public async configureSession(config: SessionConfig): Promise<void> {
    this.emit({ type: 'config', session: SessionConfigSchema.parse(config) });
  }

  public async end(): Promise<void> {
    this.emit({ type: 'end' });
  }

  public parseStreamChunk(raw: unknown): TriageStreamChunk {
    return parseTriageStreamChunk(raw);
  }

  public onSetup(listener: SetupListener): void {
    const setup = this.setup;
    if (setup !== undefined) {
      listener(setup);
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
    const reason = this.closeReason;
    if (reason !== undefined) {
      listener(reason);
      return;
    }
    this.closeListeners.push(listener);
  }

  public onTokensPlayed(listener: TokensPlayedListener): void {
    this.tokensPlayedListeners.push(listener);
  }

  private emit(frame: RelayOutgoingFrame): void {
    this.options.sendFrame(serializeOutgoingRelayFrame(frame));
  }
}
