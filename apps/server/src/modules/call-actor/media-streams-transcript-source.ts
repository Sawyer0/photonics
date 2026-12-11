import type { SttGateway, SttStream, SttTranscript } from '../../infra/stt/stt-gateway.js';

export interface MediaStreamsTranscriptSourceOptions {
  readonly stt: SttGateway;
  readonly onUtterance: (text: string) => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

/**
 * Owns the inbound STT lifecycle for a Media Streams call: lazily opens the
 * stream, queues audio until it is ready, coalesces final fragments into one
 * utterance per endpoint, and reports failures to the transport.
 */
export class MediaStreamsTranscriptSource {
  private readonly options: MediaStreamsTranscriptSourceOptions;
  private readonly pendingAudio: Buffer[] = [];
  private stream: SttStream | undefined;
  private pendingFinalText = '';

  public constructor(options: MediaStreamsTranscriptSourceOptions) {
    this.options = options;
    void this.open();
  }

  public receiveAudio(frame: Buffer): void {
    if (this.stream === undefined) {
      this.pendingAudio.push(frame);
      return;
    }
    this.stream.sendAudio(frame);
  }

  public async flushOnEndpoint(): Promise<void> {
    await this.flushFinal();
  }

  public async close(): Promise<void> {
    await this.stream?.close();
  }

  private async open(): Promise<void> {
    try {
      this.stream = await this.options.stt.openStream({
        onTranscript: (transcript) => { this.handleTranscript(transcript); },
        onError: (error) => { this.options.onFailure(error); },
      });
      for (const frame of this.pendingAudio.splice(0)) {
        this.stream.sendAudio(frame);
      }
    } catch (error: unknown) {
      this.options.onFailure(error);
    }
  }

  private handleTranscript(transcript: SttTranscript): void {
    if (!transcript.isFinal) {
      return;
    }
    this.pendingFinalText = `${this.pendingFinalText} ${transcript.text}`.trim();
    if (transcript.speechFinal) {
      void this.flushFinal();
    }
  }

  private async flushFinal(): Promise<void> {
    const text = this.pendingFinalText.trim();
    this.pendingFinalText = '';
    if (text.length === 0) {
      return;
    }
    try {
      await this.options.onUtterance(text);
    } catch (error: unknown) {
      this.options.onFailure(error);
    }
  }
}
