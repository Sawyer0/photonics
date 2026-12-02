import type {
  BestCandidate,
  CallCheckpoint,
  CampaignSpec,
  PluginCompileContext,
  PluginCompiledGoal,
  PluginEvaluationResult,
  SharedBlackboard,
  SwarmPlugin,
} from '@swarm-voice/contracts';

export class QuoteSwarmPlugin implements SwarmPlugin {
  public readonly id = 'quote-swarm';
  public readonly name = 'Quote Swarm';
  public readonly description =
    'Collects and compares price/availability quotes across multiple vendors.';

  public compileGoal(context: PluginCompileContext): PluginCompiledGoal {
    const hints: string[] = ['quote', 'estimate', 'pricing', 'availability'];
    if (typeof context.verified_user_facts['vehicle'] === 'string') {
      hints.push(context.verified_user_facts['vehicle']);
    }
    return {
      hard_constraints: [],
      ranking_rules: [
        { field: 'price_cents', direction: 'asc', weight: 1.0 },
      ],
      stt_hints: hints.slice(0, 10),
    };
  }

  public evaluateCandidate(
    _spec: CampaignSpec,
    checkpoint: CallCheckpoint,
    _blackboard: SharedBlackboard,
  ): PluginEvaluationResult {
    const rawPrice = checkpoint.facts['price_cents'];
    const price = typeof rawPrice === 'number' && Number.isFinite(rawPrice) ? rawPrice : null;
    if (price === null || price <= 0) {
      return {
        eligible: false,
        score: 0,
        failed_constraints: ['price_cents'],
      };
    }
    return {
      eligible: true,
      score: 1_000_000 / Math.max(1, price),
      failed_constraints: [],
    };
  }

  public selectBestCandidate(
    _spec: CampaignSpec,
    candidates: readonly BestCandidate[],
  ): BestCandidate | null {
    if (candidates.length === 0) {
      return null;
    }
    let best: BestCandidate | null = null;
    for (const candidate of candidates) {
      if (best === null || candidate.score > best.score) {
        best = candidate;
      }
    }
    return best;
  }
}
