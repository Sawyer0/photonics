import {
  BrowserLineEndpointSchema,
  FreightMilestoneSchema,
  LoadStatusSchema,
  type BestCandidate,
  type CallCheckpoint,
  type CampaignSpec,
  type LoadStatus,
  type PluginCompileContext,
  type PluginCompiledGoal,
  type PluginEvaluationResult,
  type SharedBlackboard,
  type SwarmPlugin,
  type TargetSpec,
} from '@swarm-voice/contracts';

export const FREIGHT_PLUGIN_ID = 'freight-swarm';

const E164_PATTERN = /^\+[1-9]\d{1,14}$/u;
const SIMULATOR_PREFIX = 'sim:';

const FREIGHT_STT_HINTS: readonly string[] = [
  'freight',
  'load',
  'pickup',
  'delivery',
  'bill of lading',
  'seal',
  'ETA',
  'breakdown',
  'detention',
];

/** Metadata every freight target must carry, validated before dialing. */
export interface FreightTargetMetadata {
  readonly load_id: string;
  readonly milestone: string;
  readonly shipper_phone: string;
  readonly scheduled_eta: string;
}

function readMetadataString(
  target: TargetSpec,
  key: string,
): string | undefined {
  const raw = target.metadata?.[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

function parseIsoMs(value: unknown): number | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Reads `scheduled_eta` from target metadata, falling back to user facts. */
export function resolveScheduledEta(spec: CampaignSpec): string | undefined {
  for (const target of spec.targets) {
    const fromTarget = readMetadataString(target, 'scheduled_eta');
    if (fromTarget !== undefined) {
      return fromTarget;
    }
  }
  const fromFacts = spec.verified_user_facts?.['scheduled_eta'];
  return typeof fromFacts === 'string' ? fromFacts : undefined;
}

function factString(
  checkpoint: CallCheckpoint,
  key: string,
): string | undefined {
  const raw = checkpoint.facts[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

/**
 * Evaluates load health deterministically:
 * - RED when an exception was latched or reported,
 * - YELLOW when the reported ETA slips past the scheduled ETA,
 * - GREEN otherwise.
 */
export function evaluateLoadStatus(
  checkpoint: CallCheckpoint,
  scheduledEta: string | undefined,
): LoadStatus {
  const reported = LoadStatusSchema.safeParse(checkpoint.facts['load_status']);
  if (reported.success && reported.data === 'RED') {
    return 'RED';
  }
  if (factString(checkpoint, 'escalation_reason') !== undefined) {
    return 'RED';
  }
  if (reported.success && reported.data === 'YELLOW') {
    return 'YELLOW';
  }
  const etaMs = parseIsoMs(checkpoint.facts['eta_iso']);
  const scheduledMs = parseIsoMs(scheduledEta);
  if (etaMs !== undefined && scheduledMs !== undefined && etaMs > scheduledMs) {
    return 'YELLOW';
  }
  return 'GREEN';
}

function scoreFor(status: LoadStatus): number {
  switch (status) {
    case 'GREEN':
      return 100;
    case 'YELLOW':
      return 50;
    case 'RED':
      return 0;
  }
}

export class FreightSwarmPlugin implements SwarmPlugin {
  public readonly id = FREIGHT_PLUGIN_ID;
  public readonly name = 'Freight Swarm';
  public readonly description =
    'Runs driver check-calls across freight milestones and reports load health.';

  public compileGoal(_context: PluginCompileContext): PluginCompiledGoal {
    return {
      hard_constraints: [],
      ranking_rules: [{ field: 'eta_iso', direction: 'asc', weight: 1.0 }],
      stt_hints: [...FREIGHT_STT_HINTS],
    };
  }

  public validateTarget(target: TargetSpec): string | null {
    const dialable = E164_PATTERN.test(target.phone)
      || target.phone.startsWith(SIMULATOR_PREFIX)
      || BrowserLineEndpointSchema.safeParse(target.phone).success;
    if (!dialable) {
      return `target ${target.id} phone must be E.164, a client:browser-line-<N>, or a sim: endpoint`;
    }
    if (readMetadataString(target, 'load_id') === undefined) {
      return `target ${target.id} is missing metadata.load_id`;
    }
    const milestone = readMetadataString(target, 'milestone');
    if (
      milestone === undefined
      || !FreightMilestoneSchema.safeParse(milestone).success
    ) {
      return `target ${target.id} is missing a valid metadata.milestone`;
    }
    const shipperPhone = readMetadataString(target, 'shipper_phone');
    if (shipperPhone === undefined || !E164_PATTERN.test(shipperPhone)) {
      return `target ${target.id} is missing an E.164 metadata.shipper_phone`;
    }
    if (parseIsoMs(readMetadataString(target, 'scheduled_eta')) === undefined) {
      return `target ${target.id} is missing a valid metadata.scheduled_eta`;
    }
    return null;
  }

  public evaluateCandidate(
    spec: CampaignSpec,
    checkpoint: CallCheckpoint,
    _blackboard: SharedBlackboard,
  ): PluginEvaluationResult {
    const milestone = factString(checkpoint, 'milestone');
    if (milestone === undefined) {
      return { eligible: false, score: 0, failed_constraints: ['milestone'] };
    }
    const status = evaluateLoadStatus(checkpoint, resolveScheduledEta(spec));
    return {
      eligible: status !== 'RED',
      score: scoreFor(status),
      failed_constraints: status === 'RED' ? ['load_status'] : [],
    };
  }

  public selectBestCandidate(
    _spec: CampaignSpec,
    candidates: readonly BestCandidate[],
  ): BestCandidate | null {
    let best: BestCandidate | null = null;
    for (const candidate of candidates) {
      if (best === null || candidate.score > best.score) {
        best = candidate;
      }
    }
    return best;
  }
}
