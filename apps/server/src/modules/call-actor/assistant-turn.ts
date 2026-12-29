import { CallActorToolCallSchema, type CallActorToolCall } from '@swarm-voice/contracts';
import type { LlmChatMessage, LlmGateway } from '../../infra/llm/llm-gateway.js';
import { CALL_ACTOR_TOOLS } from './call-actor-tools.js';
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
 * When the model emits tool calls with no spoken text (common in OpenAI/Groq
 * function calling), runs at most one bounded spoken follow-up pass with tools
 * disabled so the caller still receives a concise verbal response.
 * Returns whether any text was emitted.
 */
export async function streamAssistantTurn(deps: AssistantTurnDeps): Promise<boolean> {
  let accumulated = '';
  let emittedText = false;
  const executedResults: ToolExecutionResult[] = [];
  let calledEndCall = false;

  for await (const chunk of deps.llm.streamChat({
    messages: deps.messages,
    tools: CALL_ACTOR_TOOLS,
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
        if (actorCalls.some((call) => call.tool === 'end_call')) {
          calledEndCall = true;
        }
        const results = await deps.executeTools(actorCalls);
        executedResults.push(...results);
      }
    }
  }

  // Bounded 1-step verbal follow-up when tool calls succeeded silently.
  if (!emittedText && executedResults.length > 0 && !calledEndCall && !deps.signal.aborted) {
    const summary = executedResults
      .map((res) => `${res.tool}: ${res.ok ? 'ok' : 'failed'} (${res.detail})`)
      .join('; ');
    const followUpMessages: readonly LlmChatMessage[] = [
      ...deps.messages,
      {
        role: 'tool',
        content:
          `Recorded tool results: ${summary}. Now respond concisely to the caller in 1 to 2 short spoken sentences with no markdown.`,
      },
    ];
    for await (const chunk of deps.llm.streamChat({
      messages: followUpMessages,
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
    }
  }

  return emittedText;
}
