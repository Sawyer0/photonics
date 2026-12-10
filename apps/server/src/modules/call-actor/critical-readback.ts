import type { CallActorToolCall } from '@swarm-voice/contracts';
import { spellReadback } from './prompt-assembler.js';
import type { ToolExecutionContext, ToolExecutionResult } from './tool-executor.js';

/** Reads BOL or seal identifiers back with non-interruptible TTS. */
export function confirmCriticalReadback(
  call: Extract<CallActorToolCall, { tool: 'confirm_critical_readback' }>,
  ctx: ToolExecutionContext,
): ToolExecutionResult {
  ctx.sendNonInterruptibleText(
    `I will read that back to confirm. ${spellReadback(call.value)}. ` +
    'Please say correct if that matches.',
  );
  return {
    tool: 'confirm_critical_readback',
    ok: true,
    detail: `${call.field}=${call.value}`,
  };
}
