import { CallActorToolCallSchema, type CallActorToolCall } from '@swarm-voice/contracts';
import { z } from 'zod';

const LlmStreamChunkSchema = z.object({
  text: z.string(),
  done: z.boolean().optional(),
  tool_calls: z.array(CallActorToolCallSchema).optional(),
  toolCalls: z.array(CallActorToolCallSchema).optional(),
});

export interface LlmStreamChunk {
  readonly text: string;
  readonly done: boolean | undefined;
  readonly toolCalls: readonly CallActorToolCall[] | undefined;
}

export function parseLlmStreamChunk(raw: unknown): LlmStreamChunk {
  const parsed = LlmStreamChunkSchema.parse(raw);
  return {
    text: parsed.text,
    done: parsed.done,
    toolCalls: parsed.tool_calls ?? parsed.toolCalls,
  };
}
