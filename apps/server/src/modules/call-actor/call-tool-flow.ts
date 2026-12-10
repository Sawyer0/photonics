import type { CallActorToolCall, SharedBlackboard } from '@swarm-voice/contracts';
import { deriveCallDirective } from '../coordinator/blackboard-builder.js';
import type { RelayOutgoingFrame } from './relay-protocol.js';
import type {
  SequentialToolExecutor,
  ToolExecutionContext,
  ToolExecutionResult,
} from './tool-executor.js';

export interface CallToolFlowDeps {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly getBlackboard: () => SharedBlackboard;
  readonly setBlackboard: (next: SharedBlackboard) => void;
  readonly emit: (frame: RelayOutgoingFrame) => void;
  readonly beginRemoteHold: () => void;
  readonly executor: SequentialToolExecutor;
}

/** Executes LLM tool calls with local directive guards and relay side effects. */
export class CallToolFlow {
  private readonly deps: CallToolFlowDeps;

  public constructor(deps: CallToolFlowDeps) {
    this.deps = deps;
  }

  public async executeTools(
    calls: readonly CallActorToolCall[],
  ): Promise<readonly ToolExecutionResult[]> {
    const blackboard = this.deps.getBlackboard();
    const directive = deriveCallDirective(
      blackboard.status,
      blackboard.lock_state,
      blackboard.best_candidate,
      this.deps.targetCallId,
    );
    const refuseLock =
      (directive === 'HOLD_OFF_PENDING_LOCK' || directive === 'WIND_DOWN') &&
      calls.some((call) => call.tool === 'request_commit_lock');
    const results: ToolExecutionResult[] = [];
    for (const call of calls) {
      if (refuseLock && call.tool === 'request_commit_lock') {
        results.push({
          tool: call.tool,
          ok: false,
          detail: `Refused locally under directive ${directive}`,
        });
        continue;
      }
      const single = await this.deps.executor.executeTurnTools(
        [call],
        this.toolContext(),
      );
      results.push(...single);
      const enteredHold = single.some(
        (result) => result.tool === 'enter_remote_hold' && result.ok,
      );
      if (enteredHold) {
        this.deps.beginRemoteHold();
      }
    }
    return results;
  }

  private toolContext(): ToolExecutionContext {
    return {
      campaignId: this.deps.campaignId,
      targetCallId: this.deps.targetCallId,
      getBlackboard: this.deps.getBlackboard,
      updateBlackboard: this.deps.setBlackboard,
      sendDtmf: (digits) => {
        this.deps.emit({ type: 'sendDigits', digits });
      },
      sendNonInterruptibleText: (text) => {
        this.deps.emit({
          type: 'text',
          token: text,
          last: true,
          interruptible: false,
          preemptible: false,
        });
      },
    };
  }
}
