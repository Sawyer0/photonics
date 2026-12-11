import type { MediaStreamsPlayout } from './media-streams-playout.js';
import { SpeechChunkSchema, type SpeechChunk } from './voice-session.js';

export interface MediaStreamsSpeechWriterOptions {
  readonly playout: MediaStreamsPlayout;
}

/**
 * Accumulates streamed tokens into whole utterances and serializes TTS
 * playback so overlapping `speak` calls never interleave audio.
 */
export class MediaStreamsSpeechWriter {
  private readonly playout: MediaStreamsPlayout;
  private utteranceText = '';
  private queue: Promise<void> = Promise.resolve();

  public constructor(options: MediaStreamsSpeechWriterOptions) {
    this.playout = options.playout;
  }

  public append(chunk: SpeechChunk): Promise<void> {
    const parsed = SpeechChunkSchema.parse(chunk);
    this.utteranceText += parsed.token;
    if (!parsed.last) {
      return Promise.resolve();
    }
    const text = this.utteranceText.trim();
    this.utteranceText = '';
    if (text.length === 0) {
      return Promise.resolve();
    }
    this.queue = this.queue.then(() => this.playout.speak(text));
    return this.queue;
  }

  /** Drops buffered tokens that were superseded by a barge-in. */
  public reset(): void {
    this.utteranceText = '';
  }
}
