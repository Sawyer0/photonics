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
    const plugin = this.pluginRegistry?.get(params.spec.plugin_id);
    const evaluation =
      plugin?.evaluateCandidate(
        params.spec,
        params.checkpoint,
        params.blackboard,
      );
    if (
      evaluation !== undefined
        ? !evaluation.eligible
        : !evaluateConstraints(
            params.checkpoint.facts,
            params.spec.hard_constraints,
          ).satisfied
    ) {
      return null;
    }
    return {
      target_call_id: params.checkpoint.target_call_id,
      target_name: params.checkpoint.target_name,
      score:
        evaluation?.score ??
        scoreCandidate(params.checkpoint.facts, params.spec.ranking_rules),
      facts: params.checkpoint.facts,
      updated_at: params.checkpoint.updated_at,
    };
  }
}
