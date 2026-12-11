import type { CallActorToolCall } from '@swarm-voice/contracts';
import type { LlmChatMessage, LlmGateway } from '../../infra/llm/llm-gateway.js';
import { streamAssistantTurn } from './assistant-turn.js';
import { applyInterruptTruncation } from './interrupt-truncation.js';
import type { LocalTurn } from './prompt-assembler.js';
import type { ToolExecutionResult } from './tool-executor.js';
import type { VoiceSession } from './voice-session.js';

export interface AssistantTurnRunnerDeps {
  readonly llm: LlmGateway;
  readonly turns: LocalTurn[];
  readonly session: VoiceSession;
  readonly executeTools: (
    calls: readonly CallActorToolCall[],
  ) => Promise<readonly ToolExecutionResult[]>;
}

/**
 * Owns the single in-flight assistant turn: its abort controller, its index in
 * local history, streaming, and interrupt truncation.
 */
export class AssistantTurnRunner {
  private readonly deps: AssistantTurnRunnerDeps;
  private activeStreamAbort: AbortController | undefined;
  private inFlightAssistantIndex: number | undefined;

  public constructor(deps: AssistantTurnRunnerDeps) {
    this.deps = deps;
  }

  public async run(messages: readonly LlmChatMessage[]): Promise<void> {
    const controller = new AbortController();
    this.activeStreamAbort = controller;
    const assistantIdx = this.deps.turns.length;
    this.deps.turns.push({ role: 'assistant', content: '' });
    this.inFlightAssistantIndex = assistantIdx;

    try {
      const emittedText = await streamAssistantTurn({
        llm: this.deps.llm,
        messages,
        signal: controller.signal,
        turns: this.deps.turns,
        assistantIndex: assistantIdx,
        speak: (token, last) => this.speak(token, last),
        executeTools: this.deps.executeTools,
      });
      if (!controller.signal.aborted && emittedText) {
        await this.speak('', true);
      }
    } catch (err: unknown) {
      if (!controller.signal.aborted) { throw err; }
    } finally {
      if (this.activeStreamAbort === controller) {
        this.activeStreamAbort = undefined;
        this.inFlightAssistantIndex = undefined;
      }
    }
  }

  public abort(): void {
    this.activeStreamAbort?.abort();
    this.activeStreamAbort = undefined;
    this.inFlightAssistantIndex = undefined;
  }

  public truncate(utteranceUntilInterrupt: string): void {
    this.activeStreamAbort?.abort();
    this.activeStreamAbort = undefined;
    this.inFlightAssistantIndex = applyInterruptTruncation({
      utteranceUntilInterrupt,
      turns: this.deps.turns,
      inFlightAssistantIndex: this.inFlightAssistantIndex,
    });
  }

  private async speak(token: string, last: boolean): Promise<void> {
    await this.deps.session.speak({
      token, last, interruptible: true, preemptible: true,
    });
  }
}
