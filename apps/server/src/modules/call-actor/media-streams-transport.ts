import type { Logger } from '../../infra/logger.js';
import type { SttGateway, SttStream, SttTranscript } from '../../infra/stt/stt-gateway.js';
import type { TtsGateway } from '../../infra/tts/tts-gateway.js';
import { MediaStreamsPlayout } from './media-streams-playout.js';
import {
  decodeMediaPayload,
  type MediaStreamOutboundFrame,
} from './media-streams-protocol.js';
import type { TurnDetector } from './turn-detector.js';
import {
  CloseReasonSchema,
  SessionConfigSchema,
  SessionSetupSchema,
  SpeakerEventSchema,
  SpeechChunkSchema,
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
  type UtteranceListener,
  type VoiceSession,
} from './voice-session.js';

export interface MediaStreamsTransportOptions {
  readonly streamSid: string;
  readonly sendFrame: (frame: MediaStreamOutboundFrame) => void;
  readonly closeSocket: (code: number, reason: string) => void;
  readonly stt: SttGateway;
  readonly tts: TtsGateway;
  readonly turnDetector: TurnDetector;
  readonly logger: Logger;
  readonly correlation: () => Record<string, string | undefined>;
}

/**
 * Media Streams adapter for the `VoiceSession` port. It decodes inbound
 * mu-law audio, runs energy VAD for barge-in, streams audio to STT, and
 * delegates outbound framing and marks to `MediaStreamsPlayout`.
 */
export class MediaStreamsTransport implements VoiceSession {
  private readonly options: MediaStreamsTransportOptions;
  private readonly playout: MediaStreamsPlayout;
  private readonly setupListeners: SetupListener[] = [];
  private readonly utteranceListeners: UtteranceListener[] = [];
  private readonly interruptListeners: InterruptListener[] = [];
  private readonly dtmfListeners: DtmfListener[] = [];
  private readonly speakerListeners: SpeakerEventListener[] = [];
  private readonly closeListeners: CloseListener[] = [];
  private readonly tokensPlayedListeners: TokensPlayedListener[] = [];
  private readonly pendingAudio: Buffer[] = [];
  private setup: SessionSetup | undefined;
  private closeReason: CloseReason | undefined;
  private sttStream: SttStream | undefined;
  private pendingFinalText = '';
  private utteranceText = '';
  private speakQueue: Promise<void> = Promise.resolve();
  private closed = false;

  public constructor(options: MediaStreamsTransportOptions) {
    this.options = options;
    this.playout = new MediaStreamsPlayout({
      streamSid: options.streamSid,
      tts: options.tts,
      sendFrame: options.sendFrame,
      onError: (error) => { this.failClosed(error); },
      onAgentSpeaking: (speaking) => {
        this.emitSpeaker({
          event: speaking ? 'agentSpeaking' : 'agentSpeechEnd',
          speaker: 'agent',
          status: speaking ? 'started' : 'ended',
        });
      },
    });
    void this.openStt();
  }

  public async start(connectionType?: 'initial' | 'reconnect'): Promise<void> {
    const setup = SessionSetupSchema.parse({
      sessionId: this.options.streamSid,
      ...(connectionType !== undefined ? { connectionType } : {}),
    });
    this.setup = setup;
    for (const listener of [...this.setupListeners]) {
      listener(setup);
    }
  }

  public getStreamSid(): string {
    return this.options.streamSid;
  }

  public async receiveMedia(payload: string): Promise<void> {
    if (this.closed) {
      return;
    }
    const frame = decodeMediaPayload(payload);
    for (const event of this.options.turnDetector.pushFrame(frame)) {
      if (event.type === 'speech_started') {
        this.handleBargeIn();
      } else {
        await this.flushFinalTranscript();
      }
    }
    this.sendAudio(frame);
  }

  public receiveMark(name: string): void {
    const text = this.playout.handleMark(name);
    if (text !== undefined) {
      for (const listener of [...this.tokensPlayedListeners]) {
        listener();
      }
    }
  }

  public receiveDtmf(digit: string): void {
    for (const listener of [...this.dtmfListeners]) {
      listener(digit);
    }
  }

  public notifyClosed(reason: CloseReason): void {
    const parsed = CloseReasonSchema.parse(reason);
    if (this.closeReason !== undefined) {
      return;
    }
    this.closeReason = parsed;
    this.closed = true;
    void this.sttStream?.close();
    for (const listener of [...this.closeListeners]) {
      listener(parsed);
    }
  }

  public async speak(chunk: SpeechChunk): Promise<void> {
    const parsed = SpeechChunkSchema.parse(chunk);
    this.utteranceText += parsed.token;
    if (!parsed.last) {
      return;
    }
    const text = this.utteranceText.trim();
    this.utteranceText = '';
    if (text.length === 0) {
      return;
    }
    this.speakQueue = this.speakQueue.then(() => this.playout.speak(text));
    await this.speakQueue;
  }

  public async sendHints(hints: readonly string[]): Promise<void> {
    this.options.logger.debug(
      { ...this.options.correlation(), event: 'media_streams_hints', hints },
      'Media Streams has no hint channel; ignoring STT hints',
    );
  }

  public async sendDigits(digits: string): Promise<void> {
    this.options.logger.debug(
      { ...this.options.correlation(), event: 'media_streams_digits', digits },
      'Media Streams has no outbound DTMF channel; ignoring digits',
    );
  }

  public async configureSession(config: SessionConfig): Promise<void> {
    SessionConfigSchema.parse(config);
    this.options.logger.debug(
      { ...this.options.correlation(), event: 'media_streams_config', config },
      'Media Streams turn detection is server-side; ignoring session config',
    );
  }

  public async end(): Promise<void> {
    this.options.closeSocket(1000, 'normal');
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

  private async openStt(): Promise<void> {
    try {
      this.sttStream = await this.options.stt.openStream({
        onTranscript: (transcript) => { this.handleTranscript(transcript); },
        onError: (error) => { this.failClosed(error); },
      });
      for (const frame of this.pendingAudio.splice(0)) {
        this.sttStream.sendAudio(frame);
      }
    } catch (error: unknown) {
      this.failClosed(error);
    }
  }

  private sendAudio(frame: Buffer): void {
    if (this.sttStream === undefined) {
      this.pendingAudio.push(frame);
      return;
    }
    this.sttStream.sendAudio(frame);
  }

  private handleTranscript(transcript: SttTranscript): void {
    if (!transcript.isFinal) {
      return;
    }
    this.pendingFinalText = `${this.pendingFinalText} ${transcript.text}`.trim();
    if (transcript.speechFinal) {
      void this.flushFinalTranscript();
    }
  }

  private async flushFinalTranscript(): Promise<void> {
    const text = this.pendingFinalText.trim();
    this.pendingFinalText = '';
    if (text.length === 0) {
      return;
    }
    try {
      for (const listener of [...this.utteranceListeners]) {
        await listener(text);
      }
    } catch (error: unknown) {
      this.failClosed(error);
    }
  }

  private handleBargeIn(): void {
    this.utteranceText = '';
    const heard = this.playout.interrupt();
    if (heard === undefined) {
      return;
    }
    for (const listener of [...this.interruptListeners]) {
      listener(heard);
    }
  }

  private emitSpeaker(event: SpeakerEvent): void {
    const parsed = SpeakerEventSchema.parse(event);
    for (const listener of [...this.speakerListeners]) {
      listener(parsed);
    }
  }

  private failClosed(error: unknown): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.options.logger.error(
      { ...this.options.correlation(), event: 'media_streams_speech_failure', err: error },
      'Speech gateway failed; ending the call instead of speaking into a dead stream',
    );
    this.options.closeSocket(1011, 'speech gateway failure');
    this.notifyClosed({ code: 1011, reason: 'speech_gateway_failure' });
  }
}
