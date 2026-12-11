import { CallActorToolCallSchema, type CallActorToolCall } from '@swarm-voice/contracts';
import type { LlmChatMessage, LlmGateway } from '../../infra/llm/llm-gateway.js';
import { parseLlmStreamChunk } from './llm-stream-chunk.js';
import type { LocalTurn } from './prompt-assembler.js';
import type { ToolExecutionResult } from './tool-executor.js';

export interface AssistantTurnDeps {
  readonly llm: LlmGateway;
  readonly messages: readonly LlmChatMessage[];
  readonly signal: AbortSignal;
  readonly turns: LocalTurn[];
  readonly assistantIndex: number;
  readonly speak: (token: string, last: boolean) => Promise<void>;
  readonly executeTools: (
    calls: readonly CallActorToolCall[],
  ) => Promise<readonly ToolExecutionResult[]>;
}

/**
 * Consumes one LLM stream into the in-flight assistant turn: accumulates text,
 * forwards it to the voice session, and dispatches validated tool calls.
 * Returns whether any text was emitted.
 */
export async function streamAssistantTurn(deps: AssistantTurnDeps): Promise<boolean> {
  let accumulated = '';
  let emittedText = false;
  for await (const chunk of deps.llm.streamChat({
    messages: deps.messages,
    signal: deps.signal,
  })) {
    if (deps.signal.aborted) { break; }
    const parsed = parseLlmStreamChunk(chunk);
    if (parsed.text.length > 0) {
      accumulated += parsed.text;
      deps.turns[deps.assistantIndex] = { role: 'assistant', content: accumulated };
      await deps.speak(parsed.text, false);
      emittedText = true;
    }
    if (parsed.toolCalls !== undefined && parsed.toolCalls.length > 0) {
      const actorCalls = parsed.toolCalls
        .map((call) => CallActorToolCallSchema.safeParse(call))
        .filter((parsedCall) => parsedCall.success)
        .map((parsedCall) => parsedCall.data);
      if (actorCalls.length > 0) {
        await deps.executeTools(actorCalls);
      }
    }
  }
  return emittedText;
}
