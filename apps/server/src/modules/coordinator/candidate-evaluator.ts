import type {
  BestCandidate,
  CallCheckpoint,
  CampaignSpec,
  SharedBlackboard,
} from "@swarm-voice/contracts";
import { evaluateConstraints, scoreCandidate } from "./constraint-evaluator.js";
import { normalizeFacts, type NormalizedFacts } from "./fact-normalizer.js";
import type { PluginRegistry } from "../plugins/plugin-registry.js";

export interface CandidateEvaluationParams {
  readonly spec: CampaignSpec;
  readonly checkpoint: CallCheckpoint;
  readonly blackboard: SharedBlackboard;
}

export interface NormalizedCandidateContext {
  readonly normalized: NormalizedFacts;
  readonly constraintsSatisfied: boolean;
  readonly eligibleWhenUnconstrained: boolean;
}

export class CandidateEvaluator {
  private readonly pluginRegistry: PluginRegistry | undefined;

  public constructor(pluginRegistry: PluginRegistry | undefined) {
    this.pluginRegistry = pluginRegistry;
  }

  public normalize(
    spec: CampaignSpec,
    checkpoint: CallCheckpoint,
  ): NormalizedCandidateContext {
    const normalized = normalizeFacts(checkpoint.facts, spec.extract_fields ?? []);
    const result = evaluateConstraints(normalized.facts, spec.hard_constraints);
    const requiredKeys = (spec.extract_fields ?? [])
      .filter((field) => field.required)
      .map((field) => field.key);
    const eligibleWhenUnconstrained =
      requiredKeys.length > 0
        ? requiredKeys.every((key) => normalized.presentKeys.has(key))
        : Object.keys(checkpoint.facts).length > 0;
    return {
      normalized,
      constraintsSatisfied: result.satisfied,
      eligibleWhenUnconstrained,
    };
  }

  public evaluate(params: CandidateEvaluationParams): BestCandidate | null {
    const context = this.normalize(params.spec, params.checkpoint);
    const eligible =
      params.spec.hard_constraints.length === 0
        ? context.eligibleWhenUnconstrained
        : context.constraintsSatisfied;
    if (!eligible) {
      return null;
    }
    const normalizedCheckpoint: CallCheckpoint = {
      ...params.checkpoint,
      facts: context.normalized.facts,
      caveats: Array.from(
        new Set([...params.checkpoint.caveats, ...context.normalized.caveats]),
      ),
    };
    const plugin = this.pluginRegistry?.get(params.spec.plugin_id);
    const evaluation = plugin?.evaluateCandidate(
      params.spec,
      normalizedCheckpoint,
      params.blackboard,
    );
    if (evaluation !== undefined && !evaluation.eligible) {
      return null;
    }
    const fallbackScore = scoreCandidate(
      normalizedCheckpoint.facts,
      params.spec.ranking_rules,
    );
    const score =
      evaluation !== undefined && evaluation.score > 0
        ? evaluation.score
        : fallbackScore;
    return {
      target_call_id: normalizedCheckpoint.target_call_id,
      target_name: normalizedCheckpoint.target_name,
      score,
      facts: normalizedCheckpoint.facts,
      caveats: normalizedCheckpoint.caveats,
      updated_at: normalizedCheckpoint.updated_at,
    };
  }
}
