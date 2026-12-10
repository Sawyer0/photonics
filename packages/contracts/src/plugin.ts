import type { BestCandidate, SharedBlackboard } from './blackboard.js';
import type {
  CampaignSpec,
  HardConstraint,
  RankingRule,
  TargetSpec,
} from './campaign-spec.js';
import type { CallCheckpoint } from './checkpoint.js';

export interface PluginCompileContext {
  readonly goal: string;
  readonly verified_user_facts: Record<string, unknown>;
}

export interface PluginCompiledGoal {
  readonly hard_constraints: readonly HardConstraint[];
  readonly ranking_rules: readonly RankingRule[];
  readonly stt_hints?: readonly string[];
}

export interface PluginEvaluationResult {
  readonly eligible: boolean;
  readonly score: number;
  readonly failed_constraints: readonly string[];
}

export interface SwarmPlugin {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  compileGoal(context: PluginCompileContext): PluginCompiledGoal;
  evaluateCandidate(
    spec: CampaignSpec,
    checkpoint: CallCheckpoint,
    blackboard: SharedBlackboard,
  ): PluginEvaluationResult;
  selectBestCandidate(
    spec: CampaignSpec,
    candidates: readonly BestCandidate[],
  ): BestCandidate | null;
  /** Returns a human-readable rejection reason, or null when acceptable. */
  validateTarget?(target: TargetSpec): string | null;
  /** Called once when the campaign reaches a terminal state. */
  onCampaignCompleted?(blackboard: SharedBlackboard): void | Promise<void>;
}
