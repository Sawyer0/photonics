import { z } from 'zod';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';

export const NOTE_FLUSH_MAX_UTTERANCES = 3;
export const NOTE_FLUSH_DELAY_MS = 8000;
export const NOTE_MAX_CHARS = 400;
const NOTE_MAX_OUTPUT_TOKENS = 512;

const NoteSchema = z.object({
  note: z.string().max(NOTE_MAX_CHARS),
});

export interface NoteTakerBinding {
  postNote(body: string): Promise<void>;
}

export interface NoteTakerFlowDeps {
  readonly llm: LlmGateway;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly binding: NoteTakerBinding;
}

/**
 * Buffers recognized speech after a desk join and posts short agent notes.
 * Notes are summaries only, never a transcript and never secrets.
 */
export class NoteTakerFlow {
  private readonly deps: NoteTakerFlowDeps;
  private readonly utterances: string[] = [];
  private firstBufferedAtMs: number | undefined;
  private flushInFlight: Promise<void> | null = null;
  private stopped = false;

  public constructor(deps: NoteTakerFlowDeps) {
    this.deps = deps;
  }

  public addUtterance(text: string): void {
    if (this.stopped) {
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (this.utterances.length === 0) {
      this.firstBufferedAtMs = this.deps.clock.nowMs();
    }
    this.utterances.push(trimmed);
    if (this.utterances.length >= NOTE_FLUSH_MAX_UTTERANCES) {
      void this.flush();
    }
  }

  public flushIfDue(nowMs: number): void {
    if (this.stopped || this.firstBufferedAtMs === undefined) {
      return;
    }
    if (nowMs - this.firstBufferedAtMs >= NOTE_FLUSH_DELAY_MS) {
      void this.flush();
    }
  }

  public async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    // Wait for any in-flight flush, then flush remaining buffered utterances.
    if (this.flushInFlight !== null) {
      await this.flushInFlight;
    }
    if (this.utterances.length > 0) {
      await this.flush();
    }
  }

  private async flush(): Promise<void> {
    if (this.flushInFlight !== null || this.utterances.length === 0) {
      return;
    }
    const run = this.doFlush();
    this.flushInFlight = run;
    try {
      await run;
    } finally {
      if (this.flushInFlight === run) {
        this.flushInFlight = null;
      }
    }
  }

  private async doFlush(): Promise<void> {
    const batch = this.utterances.splice(0, this.utterances.length);
    this.firstBufferedAtMs = undefined;
    try {
      const result = await this.deps.llm.generateStructuredJson({
        systemPrompt:
          'You summarize a live dispatch call for a desk thread. ' +
          'Write 1 to 2 plain sentences. Name who said what when it matters. ' +
          'Never produce a verbatim transcript. Never include secrets, ' +
          'credentials, API keys, or tokens. ' +
          'Return ONLY a valid JSON object matching this exact schema: {"note":"string"}.',
        userPrompt: `Summarize this exchange:\n${batch.map((line) => `- ${line}`).join('\n')}`,
        schema: NoteSchema,
        maxOutputTokens: NOTE_MAX_OUTPUT_TOKENS,
        timeoutMs: 5000,
      });
      const note = result.note.trim().slice(0, NOTE_MAX_CHARS);
      if (note.length === 0) {
        this.deps.logger.warn(
          { event: 'desk_note_failed', campaign_id: this.deps.campaignId, target_call_id: this.deps.targetCallId, reason: 'empty_note' },
          'Desk note was empty',
        );
        return;
      }
      await this.bindingPost(note);
    } catch (err: unknown) {
      this.deps.logger.warn(
        { event: 'desk_note_failed', campaign_id: this.deps.campaignId, target_call_id: this.deps.targetCallId, err },
        'Failed to generate desk note',
      );
    } finally {
      // If utterances accumulated while flushing, honor the delay/count on next tick/add.
      if (!this.stopped && this.utterances.length > 0 && this.firstBufferedAtMs === undefined) {
        this.firstBufferedAtMs = this.deps.clock.nowMs();
      }
    }
  }

  private async bindingPost(note: string): Promise<void> {
    await this.deps.binding.postNote(note);
  }
}
