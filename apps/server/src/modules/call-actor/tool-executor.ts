import type { CallActorToolCall, SharedBlackboard } from '@swarm-voice/contracts';

export interface ToolExecutionContext {
  readonly campaignId: string;
  readonly targetCallId: string;
  getBlackboard(): SharedBlackboard;
  updateBlackboard(next: SharedBlackboard): void;
  sendDtmf(digits: string): void;
}

export interface CoordinatorPort {
  reportFact(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly factKey: string;
    readonly factValue: string | number | boolean;
    readonly confidence: number;
  }): Promise<{ readonly blackboard: SharedBlackboard }>;
  requestCommitLock(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly blackboardVersion: number;
    readonly summary: string;
  }): Promise<{ readonly granted: boolean; readonly blackboard: SharedBlackboard }>;
  confirmCommit(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly leaseToken: string;
    readonly confirmationCode?: string;
    readonly summary: string;
  }): Promise<{ readonly confirmed: boolean; readonly blackboard: SharedBlackboard }>;
  escalateToUser(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
    readonly reason: string;
  }): Promise<void>;
  scheduleCallback(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly fireAt: string;
    readonly reason: string;
  }): Promise<void>;
  endCall(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly outcome: 'COMPLETED' | 'DECLINED' | 'UNREACHABLE' | 'ABORTED';
    readonly summary: string;
  }): Promise<void>;
}

export interface ToolExecutionResult {
  readonly tool: CallActorToolCall['tool'];
  readonly ok: boolean;
  readonly detail: string;
}

export class SequentialToolExecutor {
  private readonly coordinator: CoordinatorPort;

  public constructor(coordinator: CoordinatorPort) {
    this.coordinator = coordinator;
  }

  public async executeTurnTools(
    calls: readonly CallActorToolCall[],
    ctx: ToolExecutionContext,
  ): Promise<readonly ToolExecutionResult[]> {
    const results: ToolExecutionResult[] = [];
    for (const call of calls) {
      const result = await this.executeSingle(call, ctx);
      results.push(result);
    }
    return results;
  }

  private async executeSingle(
    call: CallActorToolCall,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    switch (call.tool) {
      case 'report_fact': {
        const res = await this.coordinator.reportFact({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          factKey: call.fact_key,
          factValue: call.fact_value,
          confidence: call.confidence,
        });
        ctx.updateBlackboard(res.blackboard);
        return {
          tool: 'report_fact',
          ok: true,
          detail: `blackboard_version=${res.blackboard.blackboard_version}`,
        };
      }
      case 'request_commit_lock': {
        const currentVersion = ctx.getBlackboard().blackboard_version;
        const res = await this.coordinator.requestCommitLock({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          blackboardVersion: currentVersion,
          summary: call.summary,
        });
        ctx.updateBlackboard(res.blackboard);
        return {
          tool: 'request_commit_lock',
          ok: res.granted,
          detail: res.granted ? 'lock_granted' : 'lock_denied',
        };
      }
      case 'confirm_commit': {
        const res = await this.coordinator.confirmCommit({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          leaseToken: call.lease_token,
          ...(call.confirmation_code !== undefined
            ? { confirmationCode: call.confirmation_code }
            : {}),
          summary: call.summary,
        });
        ctx.updateBlackboard(res.blackboard);
        return {
          tool: 'confirm_commit',
          ok: res.confirmed,
          detail: res.confirmed ? 'booked' : 'confirm_rejected',
        };
      }
      case 'escalate_to_user': {
        await this.coordinator.escalateToUser({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          missingFactKeys: call.missing_fact_keys,
          reason: call.reason,
        });
        return { tool: 'escalate_to_user', ok: true, detail: 'escalated' };
      }
      case 'schedule_callback': {
        await this.coordinator.scheduleCallback({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          fireAt: call.fire_at,
          reason: call.reason,
        });
        return { tool: 'schedule_callback', ok: true, detail: 'scheduled' };
      }
      case 'send_dtmf': {
        ctx.sendDtmf(call.digits);
        return { tool: 'send_dtmf', ok: true, detail: call.digits };
      }
      case 'end_call': {
        await this.coordinator.endCall({
          campaignId: ctx.campaignId,
          targetCallId: ctx.targetCallId,
          outcome: call.outcome,
          summary: call.summary,
        });
        return { tool: 'end_call', ok: true, detail: call.outcome };
      }
    }
  }
}
