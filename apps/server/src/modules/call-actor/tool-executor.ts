import type { CallActorToolCall, SharedBlackboard } from '@swarm-voice/contracts';
import { spellReadback } from './prompt-assembler.js';

export interface ToolExecutionContext {
  readonly campaignId: string;
  readonly targetCallId: string;
  getBlackboard(): SharedBlackboard;
  updateBlackboard(next: SharedBlackboard): void;
  sendDtmf(digits: string): void;
  /** Emits TTS that the driver cannot interrupt (critical readbacks). */
  sendNonInterruptibleText(text: string): void;
}

export interface CoordinatorPort {
  reportFact(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly factKey: string;
    readonly factValue: string | number | boolean | null;
    readonly confidence: number;
    readonly caveat?: string;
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
  renewCommitLock(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly leaseToken: string;
  }): Promise<{ readonly renewed: boolean; readonly blackboard: SharedBlackboard }>;
  releaseCommitLock(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly leaseToken: string;
    readonly reason: string;
    readonly updatedFacts?: Record<string, unknown>;
  }): Promise<{ readonly released: boolean; readonly blackboard: SharedBlackboard }>;
  enterRemoteHold(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly reason?: string;
    readonly maxWaitSec?: number;
  }): Promise<{ readonly blackboard: SharedBlackboard }>;
  resumeRemoteHold(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
  }): Promise<{ readonly blackboard: SharedBlackboard }>;
  escalateToUser(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
    readonly reason: string;
  }): Promise<'DIALING' | 'BUSY_SMS_FALLBACK'>;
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
    readonly optedOut?: boolean;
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
      case 'report_fact':
        return this.reportFact(call, ctx);
      case 'request_commit_lock':
        return this.requestCommitLock(call, ctx);
      case 'confirm_commit':
        return this.confirmCommit(call, ctx);
      case 'renew_commit_lock':
        return this.renewCommitLock(call, ctx);
      case 'release_commit_lock':
        return this.releaseCommitLock(call, ctx);
      case 'enter_remote_hold':
        return this.enterRemoteHold(call, ctx);
      case 'escalate_to_user':
        return this.escalateToUser(call, ctx);
      case 'schedule_callback':
        return this.scheduleCallback(call, ctx);
      case 'send_dtmf':
        ctx.sendDtmf(call.digits);
        return { tool: 'send_dtmf', ok: true, detail: call.digits };
      case 'confirm_critical_readback':
        return this.confirmCriticalReadback(call, ctx);
      case 'end_call':
        return this.endCall(call, ctx);
    }
  }

  private async reportFact(
    call: Extract<CallActorToolCall, { tool: 'report_fact' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const res = await this.coordinator.reportFact({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      factKey: call.fact_key,
      factValue: call.fact_value,
      confidence: call.confidence,
      ...(call.caveat !== undefined ? { caveat: call.caveat } : {}),
    });
    ctx.updateBlackboard(res.blackboard);
    return {
      tool: 'report_fact',
      ok: true,
      detail: `blackboard_version=${res.blackboard.blackboard_version}`,
    };
  }

  private async requestCommitLock(
    call: Extract<CallActorToolCall, { tool: 'request_commit_lock' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const res = await this.coordinator.requestCommitLock({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      blackboardVersion: ctx.getBlackboard().blackboard_version,
      summary: call.summary,
    });
    ctx.updateBlackboard(res.blackboard);
    return {
      tool: 'request_commit_lock',
      ok: res.granted,
      detail: res.granted ? 'lock_granted' : 'lock_denied',
    };
  }

  private async confirmCommit(
    call: Extract<CallActorToolCall, { tool: 'confirm_commit' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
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

  private async renewCommitLock(
    call: Extract<CallActorToolCall, { tool: 'renew_commit_lock' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const res = await this.coordinator.renewCommitLock({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      leaseToken: call.lease_token,
    });
    ctx.updateBlackboard(res.blackboard);
    return {
      tool: 'renew_commit_lock',
      ok: res.renewed,
      detail: res.renewed ? 'lease_renewed' : 'lease_renewal_rejected',
    };
  }

  private async releaseCommitLock(
    call: Extract<CallActorToolCall, { tool: 'release_commit_lock' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const res = await this.coordinator.releaseCommitLock({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      leaseToken: call.lease_token,
      reason: call.reason,
      ...(call.updated_facts !== undefined
        ? { updatedFacts: call.updated_facts }
        : {}),
    });
    ctx.updateBlackboard(res.blackboard);
    return {
      tool: 'release_commit_lock',
      ok: res.released,
      detail: res.released ? 'lease_released' : 'lease_release_rejected',
    };
  }

  private async enterRemoteHold(
    call: Extract<CallActorToolCall, { tool: 'enter_remote_hold' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const res = await this.coordinator.enterRemoteHold({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      ...(call.reason !== undefined ? { reason: call.reason } : {}),
      ...(call.max_wait_sec !== undefined ? { maxWaitSec: call.max_wait_sec } : {}),
    });
    ctx.updateBlackboard(res.blackboard);
    return { tool: 'enter_remote_hold', ok: true, detail: 'remote_hold' };
  }

  private async escalateToUser(
    call: Extract<CallActorToolCall, { tool: 'escalate_to_user' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const outcome = await this.coordinator.escalateToUser({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      missingFactKeys: call.missing_fact_keys,
      reason: call.reason,
    });
    return { tool: 'escalate_to_user', ok: true, detail: outcome };
  }

  private async scheduleCallback(
    call: Extract<CallActorToolCall, { tool: 'schedule_callback' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    await this.coordinator.scheduleCallback({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      fireAt: call.fire_at,
      reason: call.reason,
    });
    return { tool: 'schedule_callback', ok: true, detail: 'scheduled' };
  }

  private async confirmCriticalReadback(
    call: Extract<CallActorToolCall, { tool: 'confirm_critical_readback' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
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

  private async endCall(
    call: Extract<CallActorToolCall, { tool: 'end_call' }>,
    ctx: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    await this.coordinator.endCall({
      campaignId: ctx.campaignId,
      targetCallId: ctx.targetCallId,
      outcome: call.outcome,
      summary: call.summary,
      ...(call.opted_out !== undefined ? { optedOut: call.opted_out } : {}),
    });
    return { tool: 'end_call', ok: true, detail: call.outcome };
  }
}
