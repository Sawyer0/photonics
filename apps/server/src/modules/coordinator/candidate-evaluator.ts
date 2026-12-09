import type {
  BestCandidate,
  CallCheckpoint,
  CampaignSpec,
  SharedBlackboard,
} from "@swarm-voice/contracts";
import { evaluateConstraints, scoreCandidate } from "./constraint-evaluator.js";
import type { PluginRegistry } from "../plugins/plugin-registry.js";

export interface CandidateEvaluationParams {
  readonly spec: CampaignSpec;
  readonly checkpoint: CallCheckpoint;
  readonly blackboard: SharedBlackboard;
}

export class CandidateEvaluator {
  private readonly pluginRegistry: PluginRegistry | undefined;

  public constructor(pluginRegistry: PluginRegistry | undefined) {
    this.pluginRegistry = pluginRegistry;
  }

  public evaluate(params: CandidateEvaluationParams): BestCandidate | null {
    if (
      !evaluateConstraints(
        params.checkpoint.facts,
        params.spec.hard_constraints,
      ).satisfied
    ) {
      return null;
    }
    const plugin = this.pluginRegistry?.get(params.spec.plugin_id);
    const evaluation = plugin?.evaluateCandidate(
      params.spec,
      params.checkpoint,
      params.blackboard,
    );
    if (evaluation !== undefined && !evaluation.eligible) {
      return null;
    }
    const fallbackScore = scoreCandidate(
      params.checkpoint.facts,
      params.spec.ranking_rules,
    );
    const score =
      evaluation !== undefined && evaluation.score > 0
        ? evaluation.score
        : fallbackScore;
    return {
      target_call_id: params.checkpoint.target_call_id,
      target_name: params.checkpoint.target_name,
      score,
      facts: params.checkpoint.facts,
      caveats: params.checkpoint.caveats,
      updated_at: params.checkpoint.updated_at,
    };
  }
}
