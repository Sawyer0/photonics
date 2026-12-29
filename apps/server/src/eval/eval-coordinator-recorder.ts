import type { SharedBlackboard } from '@swarm-voice/contracts';
import type { CoordinatorPort } from '../modules/call-actor/coordinator-port.js';

export interface RecordedFactReport {
  readonly factKey: string;
  readonly factValue: string | number | boolean | null;
  readonly confidence: number;
  readonly caveat?: string;
}

export interface RecordedEscalation {
  readonly missingFactKeys: readonly string[];
  readonly reason: string;
}

export interface RecordedCallback {
  readonly fireAt: string;
  readonly reason: string;
}

export interface RecordedCallEnd {
  readonly outcome: 'COMPLETED' | 'DECLINED' | 'UNREACHABLE' | 'ABORTED';
  readonly summary: string;
  readonly optedOut?: boolean;
}

export type EscalationOutcome =
  | 'DISPATCHER_AVAILABLE'
  | 'DISPATCHER_BUSY'
  | 'NO_DISPATCHER_ON_SHIFT'
  | 'ESCALATION_FAILED';

export function makeEvalBlackboard(
  campaignId: string,
  version: number,
): SharedBlackboard {
  return {
    campaign_id: campaignId,
    status: 'ACTIVE',
    blackboard_version: version,
    directive: 'CONTINUE',
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    verified_user_facts: {},
    active_call_count: 1,
    updated_at: '2026-12-29T12:00:00.000Z',
  };
}

/**
 * In-memory CoordinatorPort used during text-only CallActor evaluations.
 * Records every tool invocation so scenarios can grade tool-call accuracy.
 */
export class EvalCoordinatorRecorder implements CoordinatorPort {
  public readonly facts: RecordedFactReport[] = [];
  public readonly escalations: RecordedEscalation[] = [];
  public readonly callbacks: RecordedCallback[] = [];
  public readonly endedCalls: RecordedCallEnd[] = [];
  public holdForTransferCount = 0;

  private readonly campaignId: string;
  private readonly escalationOutcome: EscalationOutcome;
  private version = 1;

  public constructor(
    campaignId: string,
    escalationOutcome: EscalationOutcome = 'DISPATCHER_AVAILABLE',
  ) {
    this.campaignId = campaignId;
    this.escalationOutcome = escalationOutcome;
  }

  public async reportFact(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly factKey: string;
    readonly factValue: string | number | boolean | null;
    readonly confidence: number;
    readonly caveat?: string;
  }): Promise<{ readonly blackboard: SharedBlackboard }> {
    this.facts.push({
      factKey: input.factKey,
      factValue: input.factValue,
      confidence: input.confidence,
      ...(input.caveat !== undefined ? { caveat: input.caveat } : {}),
    });
    this.version += 1;
    return { blackboard: makeEvalBlackboard(this.campaignId, this.version) };
  }

  public async requestCommitLock(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly blackboardVersion: number;
    readonly summary: string;
  }): Promise<{ readonly granted: boolean; readonly blackboard: SharedBlackboard }> {
    return {
      granted: input.blackboardVersion === this.version,
      blackboard: makeEvalBlackboard(this.campaignId, this.version),
    };
  }

  public async confirmCommit(): Promise<{
    readonly confirmed: boolean;
    readonly blackboard: SharedBlackboard;
  }> {
    return {
      confirmed: true,
      blackboard: makeEvalBlackboard(this.campaignId, this.version),
    };
  }

  public async renewCommitLock(): Promise<{
    readonly renewed: boolean;
    readonly blackboard: SharedBlackboard;
  }> {
    return {
      renewed: true,
      blackboard: makeEvalBlackboard(this.campaignId, this.version),
    };
  }

  public async releaseCommitLock(): Promise<{
    readonly released: boolean;
    readonly blackboard: SharedBlackboard;
  }> {
    return {
      released: true,
      blackboard: makeEvalBlackboard(this.campaignId, this.version),
    };
  }

  public async enterRemoteHold(): Promise<{ readonly blackboard: SharedBlackboard }> {
    return { blackboard: makeEvalBlackboard(this.campaignId, this.version) };
  }

  public async resumeRemoteHold(): Promise<{ readonly blackboard: SharedBlackboard }> {
    return { blackboard: makeEvalBlackboard(this.campaignId, this.version) };
  }

  public async escalateToUser(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly missingFactKeys: readonly string[];
    readonly reason: string;
  }): Promise<EscalationOutcome> {
    this.escalations.push({
      missingFactKeys: [...input.missingFactKeys],
      reason: input.reason,
    });
    return this.escalationOutcome;
  }

  public async holdForTransfer(): Promise<void> {
    this.holdForTransferCount += 1;
  }

  public async scheduleCallback(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly fireAt: string;
    readonly reason: string;
  }): Promise<void> {
    this.callbacks.push({
      fireAt: input.fireAt,
      reason: input.reason,
    });
  }

  public async endCall(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly outcome: 'COMPLETED' | 'DECLINED' | 'UNREACHABLE' | 'ABORTED';
    readonly summary: string;
    readonly optedOut?: boolean;
  }): Promise<void> {
    this.endedCalls.push({
      outcome: input.outcome,
      summary: input.summary,
      ...(input.optedOut !== undefined ? { optedOut: input.optedOut } : {}),
    });
  }
}
