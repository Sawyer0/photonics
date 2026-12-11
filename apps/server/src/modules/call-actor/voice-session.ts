import { z } from 'zod';
import {
  CallActorToolCallSchema,
  InboundTriageToolCallSchema,
} from '@swarm-voice/contracts';

/**
 * Consumer-owned voice transport port. `CallActor` defines what it needs and
 * transport adapters (ConversationRelay today, Media Streams later) satisfy it.
 */

export const SpeechChunkSchema = z
  .object({
    token: z.string(),
    last: z.boolean(),
    interruptible: z.boolean(),
    preemptible: z.boolean(),
  })
  .strict();
export type SpeechChunk = z.infer<typeof SpeechChunkSchema>;

export const SessionConfigSchema = z
  .object({
    speechTimeout: z.string().min(1).optional(),
    turnMinSilence: z.string().min(1).optional(),
  })
  .strict();
export type SessionConfig = z.infer<typeof SessionConfigSchema>;

export const SpeakerEventSchema = z
  .object({
    event: z
      .enum(['agentSpeaking', 'agentSpeechEnd', 'clientSpeaking', 'clientSpeechEnd'])
      .optional(),
    speaker: z.enum(['agent', 'client']).optional(),
    status: z.enum(['started', 'ended']).optional(),
  })
  .strict();
export type SpeakerEvent = z.infer<typeof SpeakerEventSchema>;

export const SessionSetupSchema = z
  .object({
    sessionId: z.string().min(1),
    connectionType: z.enum(['initial', 'reconnect']).optional(),
  })
  .strict();
export type SessionSetup = z.infer<typeof SessionSetupSchema>;

export const CloseReasonSchema = z
  .object({
    code: z.number().int().optional(),
    reason: z.string().optional(),
  })
  .strict();
export type CloseReason = z.infer<typeof CloseReasonSchema>;

export type SetupListener = (setup: SessionSetup) => void;
export type UtteranceListener = (text: string) => void | Promise<void>;
export type InterruptListener = (heard: string) => void;
export type DtmfListener = (digit: string) => void | Promise<void>;
export type SpeakerEventListener = (event: SpeakerEvent) => void;
export type CloseListener = (reason: CloseReason) => void;
export type TokensPlayedListener = () => void;

const TriageToolCallSchema = z.union([
  CallActorToolCallSchema,
  InboundTriageToolCallSchema,
]);

const TriageStreamChunkSchema = z.object({
  text: z.string(),
  done: z.boolean().optional(),
  tool_calls: z.array(TriageToolCallSchema).optional(),
  toolCalls: z.array(TriageToolCallSchema).optional(),
});

export interface TriageStreamChunk {
  readonly text: string;
  readonly done: boolean | undefined;
  readonly toolCalls: readonly unknown[] | undefined;
}

/** Parses one LLM stream chunk for triage; throws on malformed chunks. */
export function parseTriageStreamChunk(raw: unknown): TriageStreamChunk {
  const parsed = TriageStreamChunkSchema.parse(raw);
  return {
    text: parsed.text,
    done: parsed.done,
    toolCalls: parsed.tool_calls ?? parsed.toolCalls,
  };
}

export interface VoiceSession {
  speak(chunk: SpeechChunk): Promise<void>;
  sendHints(hints: readonly string[]): Promise<void>;
  sendDigits(digits: string): Promise<void>;
  configureSession(config: SessionConfig): Promise<void>;
  end(): Promise<void>;
  parseStreamChunk(raw: unknown): TriageStreamChunk;
  onSetup(listener: SetupListener): void;
  onUtterance(listener: UtteranceListener): void;
  onInterrupt(listener: InterruptListener): void;
  onDtmf(listener: DtmfListener): void;
  onSpeakerEvent(listener: SpeakerEventListener): void;
  onClose(listener: CloseListener): void;
  onTokensPlayed(listener: TokensPlayedListener): void;
}
