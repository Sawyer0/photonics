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

export class SlotHuntPlugin implements SwarmPlugin {
  public readonly id = 'slot-hunt';
  public readonly name = 'Slot Hunt';
  public readonly description =
    'Finds and books the earliest eligible appointment slot across providers.';

  public compileGoal(_context: PluginCompileContext): PluginCompiledGoal {
    return {
      hard_constraints: [],
      ranking_rules: [
        { field: 'slot_iso', direction: 'asc', weight: 1.0 },
      ],
      stt_hints: ['appointment', 'earliest', 'opening', 'cancellation', 'slot'],
    };
  }

  public evaluateCandidate(
    _spec: CampaignSpec,
    checkpoint: CallCheckpoint,
    _blackboard: SharedBlackboard,
  ): PluginEvaluationResult {
    const rawSlot = checkpoint.facts['slot_iso'];
    if (typeof rawSlot !== 'string' || rawSlot.trim().length === 0) {
      return {
        eligible: false,
        score: 0,
        failed_constraints: ['slot_iso'],
      };
    }
    const parsedMs = Date.parse(rawSlot);
    if (Number.isNaN(parsedMs)) {
      return {
        eligible: false,
        score: 0,
        failed_constraints: ['slot_iso'],
      };
    }
    return {
      eligible: true,
      score: 1 / Math.max(1, parsedMs),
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
