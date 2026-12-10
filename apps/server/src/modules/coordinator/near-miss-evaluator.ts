import type {
  BestCandidate,
  CallCheckpoint,
  CampaignSpec,
  NearMissSummary,
  NearMissViolation,
} from "@swarm-voice/contracts";
import type { CandidateEvaluator } from "./candidate-evaluator.js";
import { evaluateConstraints, type ConstraintViolation } from "./constraint-evaluator.js";

export function rankCandidates(
  candidates: readonly BestCandidate[],
): readonly BestCandidate[] {
  return [...candidates].sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    const leftTime = Date.parse(left.updated_at);
    const rightTime = Date.parse(right.updated_at);
    if (leftTime !== rightTime) {
      return leftTime - rightTime;
    }
    return left.target_call_id.localeCompare(right.target_call_id);
  });
}

function violationDelta(violation: ConstraintViolation): number {
  if (typeof violation.actual === "number" && typeof violation.expected === "number") {
    const scale = Math.max(Math.abs(violation.expected), 1);
    return Math.abs(violation.actual - violation.expected) / scale;
  }
  return 1;
}

function toNearMissViolation(
  violation: ConstraintViolation,
): NearMissViolation {
  return {
    field: violation.field,
    operator: violation.operator,
    expected: violation.expected,
    actual: violation.actual,
    delta: violationDelta(violation),
  };
}

export function buildNearMisses(
  spec: CampaignSpec,
  checkpoints: readonly CallCheckpoint[],
  evaluator: CandidateEvaluator,
): readonly NearMissSummary[] {
  const nearMisses: NearMissSummary[] = [];
  for (const checkpoint of checkpoints) {
    if (Object.keys(checkpoint.facts).length === 0) {
      continue;
    }
    const context = evaluator.normalize(spec, checkpoint);
    if (context.constraintsSatisfied) {
      continue;
    }
    const result = evaluateConstraints(
      context.normalized.facts,
      spec.hard_constraints,
    );
    if (result.violations.length === 0) {
      continue;
    }
    const violations = result.violations.map(toNearMissViolation);
    nearMisses.push({
      target_call_id: checkpoint.target_call_id,
      target_name: checkpoint.target_name,
      failed_constraint_count: violations.length,
      normalized_violation_sum: violations.reduce(
        (total, violation) => total + violation.delta,
        0,
      ),
      violations,
      facts: context.normalized.facts,
      caveats: Array.from(
        new Set([...checkpoint.caveats, ...context.normalized.caveats]),
      ),
    });
  }
  return nearMisses.sort((left, right) => {
    if (left.failed_constraint_count !== right.failed_constraint_count) {
      return left.failed_constraint_count - right.failed_constraint_count;
    }
    if (left.normalized_violation_sum !== right.normalized_violation_sum) {
      return left.normalized_violation_sum - right.normalized_violation_sum;
    }
    return left.target_call_id.localeCompare(right.target_call_id);
  });
}
