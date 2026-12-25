import type { SharedBlackboard } from '@swarm-voice/contracts';

/**
 * Narrow coordinator surface used by call actors and tool executors. The
 * server-side implementation owns database access and coordinator commands;
 * `modules/call-actor/` only sees typed async results.
 */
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
  }): Promise<
    | 'DISPATCHER_AVAILABLE'
    | 'DISPATCHER_BUSY'
    | 'NO_DISPATCHER_ON_SHIFT'
    | 'ESCALATION_FAILED'
  >;
  /** Holds the driver leg after the AI transfer announcement completes. */
  holdForTransfer?(input: {
    readonly campaignId: string;
    readonly targetCallId: string;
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
    readonly optedOut?: boolean;
  }): Promise<void>;
}
