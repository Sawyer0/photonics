import type { CoordinatorEvent } from '@swarm-voice/contracts';

export interface HitlEscalatedEventDetails {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly missingFactKeys: readonly string[];
  readonly factKeyHash: string;
  readonly occurredAt: string;
}

export function buildHitlEscalatedEvent(
  details: HitlEscalatedEventDetails,
): CoordinatorEvent {
  return {
    type: 'HITL_ESCALATED',
    campaign_id: details.campaignId,
    target_call_id: details.targetCallId,
    missing_fact_keys: [...details.missingFactKeys],
    fact_key_hash: details.factKeyHash,
    occurred_at: details.occurredAt,
  };
}
