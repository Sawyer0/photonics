import {
  CallActorToolCallSchema,
  InboundTriageToolCallSchema,
  type CallActorToolCall,
} from '@swarm-voice/contracts';
import { z } from 'zod';

export const KNOWN_RELAY_ERROR_CODES = new Set<number>([64101, 64105, 64106, 64107]);

export const RelaySetupFrameSchema = z.object({
  type: z.literal('setup'),
  sessionId: z.string().min(1),
  callSid: z.string().min(1),
  from: z.string().optional(),
  to: z.string().optional(),
  direction: z.string().optional(),
  connectionType: z.enum(['initial', 'reconnect']).optional(),
  customParameters: z.record(z.string(), z.string()).optional(),
});
export type RelaySetupFrame = z.infer<typeof RelaySetupFrameSchema>;

export const RelayPromptFrameSchema = z.object({
  type: z.literal('prompt'),
  voicePrompt: z.string(),
  lang: z.string().optional(),
  last: z.boolean().optional(),
});
export type RelayPromptFrame = z.infer<typeof RelayPromptFrameSchema>;

export const RelayInterruptFrameSchema = z.object({
  type: z.literal('interrupt'),
  utteranceUntilInterrupt: z.string(),
  durationUntilInterruptMs: z.number().nonnegative().optional(),
});
export type RelayInterruptFrame = z.infer<typeof RelayInterruptFrameSchema>;

export const RelayDtmfFrameSchema = z.object({
  type: z.literal('dtmf'),
  digit: z.string().min(1),
});
export type RelayDtmfFrame = z.infer<typeof RelayDtmfFrameSchema>;

export const RelaySpeakerEventsFrameSchema = z.object({
  type: z.literal('speaker-events'),
  event: z
    .enum(['agentSpeaking', 'agentSpeechEnd', 'clientSpeaking', 'clientSpeechEnd'])
    .optional(),
  speaker: z.enum(['agent', 'client']).optional(),
  status: z.enum(['started', 'ended']).optional(),
});
export type RelaySpeakerEventsFrame = z.infer<typeof RelaySpeakerEventsFrameSchema>;

export const RelayInfoFrameSchema = z.object({
  type: z.literal('info'),
  name: z.string().min(1),
  value: z.unknown().optional(),
});
export type RelayInfoFrame = z.infer<typeof RelayInfoFrameSchema>;

export const TOKENS_PLAYED_INFO_NAME = 'tokens-played';

/** True when ConversationRelay finished playing the queued TTS. */
export function isTokensPlayedInfoFrame(frame: RelayIncomingFrame): boolean {
  return frame.type === 'info' && frame.name === TOKENS_PLAYED_INFO_NAME;
}

export const RelayErrorFrameSchema = z.object({
  type: z.literal('error'),
  description: z.string(),
  code: z.union([z.number().int(), z.string()]).optional(),
});
export type RelayErrorFrame = z.infer<typeof RelayErrorFrameSchema>;

export const RelayIncomingFrameSchema = z.discriminatedUnion('type', [
  RelaySetupFrameSchema,
  RelayPromptFrameSchema,
  RelayInterruptFrameSchema,
  RelayDtmfFrameSchema,
  RelaySpeakerEventsFrameSchema,
  RelayInfoFrameSchema,
  RelayErrorFrameSchema,
]);
export type RelayIncomingFrame = z.infer<typeof RelayIncomingFrameSchema>;

export const RelayOutgoingTextFrameSchema = z
  .object({
    type: z.literal('text'),
    token: z.string(),
    last: z.boolean(),
    interruptible: z.boolean(),
    preemptible: z.boolean(),
  })
  .strict();
export type RelayOutgoingTextFrame = z.infer<typeof RelayOutgoingTextFrameSchema>;

export const RelayOutgoingPlayFrameSchema = z
  .object({
    type: z.literal('play'),
    source: z.string().min(1),
    loop: z.number().int().nonnegative().optional(),
    interruptible: z.boolean(),
    preemptible: z.boolean(),
  })
  .strict();
export type RelayOutgoingPlayFrame = z.infer<typeof RelayOutgoingPlayFrameSchema>;

export const RelayOutgoingHintsFrameSchema = z
  .object({
    type: z.literal('hints'),
    // Twilio expects one comma-separated string; an empty string clears hints.
    hints: z.string(),
  })
  .strict();
export type RelayOutgoingHintsFrame = z.infer<typeof RelayOutgoingHintsFrameSchema>;

export const RelayOutgoingSendDigitsFrameSchema = z
  .object({
    type: z.literal('sendDigits'),
    digits: z.string().min(1),
  })
  .strict();
export type RelayOutgoingSendDigitsFrame = z.infer<typeof RelayOutgoingSendDigitsFrameSchema>;

export const RelayOutgoingEndFrameSchema = z
  .object({
    type: z.literal('end'),
    handoffData: z.string().optional(),
  })
  .strict();
export type RelayOutgoingEndFrame = z.infer<typeof RelayOutgoingEndFrameSchema>;

export const RelayOutgoingConfigFrameSchema = z
  .object({
    type: z.literal('config'),
    session: z
      .object({
        speechTimeout: z.string().min(1).optional(),
        turnMinSilence: z.string().min(1).optional(),
      })
      .strict(),
  })
  .strict();
export type RelayOutgoingConfigFrame = z.infer<typeof RelayOutgoingConfigFrameSchema>;

export const RelayOutgoingFrameSchema = z.discriminatedUnion('type', [
  RelayOutgoingTextFrameSchema,
  RelayOutgoingPlayFrameSchema,
  RelayOutgoingHintsFrameSchema,
  RelayOutgoingSendDigitsFrameSchema,
  RelayOutgoingEndFrameSchema,
  RelayOutgoingConfigFrameSchema,
]);
export type RelayOutgoingFrame = z.infer<typeof RelayOutgoingFrameSchema>;

export function parseIncomingRelayFrame(raw: unknown): RelayIncomingFrame {
  return RelayIncomingFrameSchema.parse(raw);
}

export function serializeOutgoingRelayFrame(frame: RelayOutgoingFrame): string {
  const validated = RelayOutgoingFrameSchema.parse(frame);
  return JSON.stringify(validated);
}

const LlmStreamChunkSchema = z.object({
  text: z.string(),
  done: z.boolean().optional(),
  tool_calls: z.array(CallActorToolCallSchema).optional(),
  toolCalls: z.array(CallActorToolCallSchema).optional(),
});

export interface RelayToolStreamChunk {
  readonly text: string;
  readonly done: boolean | undefined;
  readonly toolCalls: readonly CallActorToolCall[] | undefined;
}

export function parseLlmStreamChunk(raw: unknown): RelayToolStreamChunk {
  const parsed = LlmStreamChunkSchema.parse(raw);
  return {
    text: parsed.text,
    done: parsed.done,
    toolCalls: parsed.tool_calls ?? parsed.toolCalls,
  };
}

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

export function parseTriageStreamChunk(raw: unknown): TriageStreamChunk {
  const parsed = TriageStreamChunkSchema.parse(raw);
  return {
    text: parsed.text,
    done: parsed.done,
    toolCalls: parsed.tool_calls ?? parsed.toolCalls,
  };
}

export function isKnownRelayErrorCode(code: number | string | undefined): boolean {
  if (code === undefined) {
    return false;
  }
  const numeric = typeof code === 'number' ? code : Number.parseInt(code, 10);
  return Number.isInteger(numeric) && KNOWN_RELAY_ERROR_CODES.has(numeric);
}
