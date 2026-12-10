import type { LocalTurn } from './prompt-assembler.js';

export interface InterruptTruncationInput {
  readonly utteranceUntilInterrupt: string;
  readonly turns: LocalTurn[];
  readonly inFlightAssistantIndex: number | undefined;
}

/**
 * Rewrites the in-flight or last assistant turn to exactly what the
 * counterparty heard before interrupting. Returns the new in-flight index.
 */
export function applyInterruptTruncation(
  input: InterruptTruncationInput,
): number | undefined {
  const { utteranceUntilInterrupt, turns, inFlightAssistantIndex } = input;
  if (inFlightAssistantIndex !== undefined) {
    turns[inFlightAssistantIndex] = {
      role: 'assistant',
      content: utteranceUntilInterrupt,
    };
    return undefined;
  }
  if (turns.length > 0) {
    const lastIdx = turns.length - 1;
    if (turns[lastIdx]?.role === 'assistant') {
      turns[lastIdx] = {
        role: 'assistant',
        content: utteranceUntilInterrupt,
      };
    }
  }
  return undefined;
}
