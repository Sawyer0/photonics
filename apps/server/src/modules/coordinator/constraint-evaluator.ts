import type { HardConstraint, RankingRule } from "@swarm-voice/contracts";

export interface ConstraintViolation {
  readonly field: string;
  readonly operator: HardConstraint["operator"];
  readonly expected: HardConstraint["value"];
  readonly actual: unknown;
  readonly reason: string;
}

export interface ConstraintEvaluationResult {
  readonly satisfied: boolean;
  readonly violations: readonly ConstraintViolation[];
}

type OperatorFn = (actual: unknown, expected: HardConstraint["value"]) => boolean;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toTimestampMs(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const OPERATORS: Readonly<Record<HardConstraint["operator"], OperatorFn>> = {
  lte: (actual, expected) => {
    const a = toFiniteNumber(actual);
    const b = toFiniteNumber(expected);
    return a !== null && b !== null && a <= b;
  },
  gte: (actual, expected) => {
    const a = toFiniteNumber(actual);
    const b = toFiniteNumber(expected);
    return a !== null && b !== null && a >= b;
  },
  eq: (actual, expected) => actual === expected,
  neq: (actual, expected) => actual !== expected,
  in: (actual, expected) =>
    Array.isArray(expected) && expected.includes(String(actual)),
  contains: (actual, expected) => {
    if (typeof actual === "string" && typeof expected === "string") {
      return actual.toLowerCase().includes(expected.toLowerCase());
    }
    if (Array.isArray(actual)) {
      return actual.includes(expected);
    }
    return false;
  },
  before: (actual, expected) => {
    const a = toTimestampMs(actual);
    const b = toTimestampMs(expected);
    return a !== null && b !== null && a < b;
  },
  after: (actual, expected) => {
    const a = toTimestampMs(actual);
    const b = toTimestampMs(expected);
    return a !== null && b !== null && a > b;
  },
};

export function evaluateConstraints(
  facts: Readonly<Record<string, unknown>>,
  constraints: readonly HardConstraint[],
): ConstraintEvaluationResult {
  const violations: ConstraintViolation[] = [];

  for (const constraint of constraints) {
    const actual = facts[constraint.field];
    if (actual === undefined || actual === null) {
      violations.push({
        field: constraint.field,
        operator: constraint.operator,
        expected: constraint.value,
        actual,
        reason: `Missing required fact: ${constraint.field}`,
      });
      continue;
    }

    const op = OPERATORS[constraint.operator];
    if (!op(actual, constraint.value)) {
      const summary = `${constraint.field} ${constraint.operator} ${String(constraint.value)}`;
      violations.push({
        field: constraint.field,
        operator: constraint.operator,
        expected: constraint.value,
        actual,
        reason: `Constraint failed: ${summary}`,
      });
    }
  }

  return {
    satisfied: violations.length === 0,
    violations,
  };
}

export function scoreCandidate(
  facts: Readonly<Record<string, unknown>>,
  rules: readonly RankingRule[],
): number {
  let score = 0;
  for (const rule of rules) {
    const value = toFiniteNumber(facts[rule.field]);
    if (value === null) {
      continue;
    }
    score += rule.direction === "asc" ? -value * rule.weight : value * rule.weight;
  }
  return Number.isFinite(score) ? score : 0;
}
