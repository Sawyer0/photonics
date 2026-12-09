import { describe, expect, it } from "vitest";
import {
  buildSharedBlackboard,
  deriveCallDirective,
  estimateBlackboardTokens,
} from "../../src/modules/coordinator/blackboard-builder.js";
import {
  evaluateConstraints,
  scoreCandidate,
} from "../../src/modules/coordinator/constraint-evaluator.js";

describe("ConstraintEvaluator", () => {
  it("evaluates hard constraints deterministically across operators", () => {
    const constraints = [
      { field: "price", operator: "lte" as const, value: 150 },
      { field: "in_stock", operator: "eq" as const, value: true },
      { field: "tier", operator: "in" as const, value: ["standard", "express"] },
      { field: "notes", operator: "contains" as const, value: "warranty" },
    ];

    const passing = evaluateConstraints(
      { price: 120, in_stock: true, tier: "express", notes: "Includes 1-year warranty" },
      constraints,
    );
    expect(passing.satisfied).toBe(true);
    expect(passing.violations).toHaveLength(0);

    const failing = evaluateConstraints(
      { price: 180, in_stock: true, tier: "basic", notes: "No coverage" },
      constraints,
    );
    expect(failing.satisfied).toBe(false);
    expect(failing.violations).toHaveLength(3);
  });

  it("scores candidates using ranking rules", () => {
    const rules = [
      { field: "price", direction: "asc" as const, weight: 2 },
      { field: "rating", direction: "desc" as const, weight: 10 },
    ];
    const cheapHighRated = scoreCandidate({ price: 100, rating: 4.8 }, rules);
    const priceyLowRated = scoreCandidate({ price: 140, rating: 4.0 }, rules);
    expect(cheapHighRated).toBeGreaterThan(priceyLowRated);
  });
});

describe("BlackboardBuilder", () => {
  it("projects compact <150-token SharedBlackboard and per-call directives", () => {
    const bb = buildSharedBlackboard({
      campaignId: "cmp_1",
      status: "ACTIVE",
      blackboardVersion: 2,
      bestCandidate: {
        target_call_id: "cmp_1:t1",
        target_name: "Shop A",
        score: -200,
        facts: { price: 100 },
        caveats: [],
        updated_at: "2026-12-02T12:00:00.000Z",
      },
      lockState: { status: "UNLOCKED" },
      verifiedUserFacts: { zip: "94107" },
      activeCallCount: 2,
      updatedAtIso: "2026-12-02T12:00:00.000Z",
    });

    expect(estimateBlackboardTokens(bb)).toBeLessThan(150);
    expect(bb.directive).toBe("PIVOT_NEGOTIATION");
    expect(deriveCallDirective(bb.status, bb.lock_state, bb.best_candidate, "cmp_1:t2")).toBe(
      "BEAT_OFFER",
    );
    expect(deriveCallDirective(bb.status, bb.lock_state, bb.best_candidate, "cmp_1:t1")).toBe(
      "CONTINUE",
    );
  });
});
