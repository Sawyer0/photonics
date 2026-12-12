import type { CoordinatorEvent } from '@swarm-voice/contracts';
import type { HandoffPayload } from './handoff-payload.js';

export type HandoffAttemptOutcome = 'REDIRECTED' | 'FAILED' | 'COALESCED' | 'UNCERTAIN';
export type DispatcherOutcome = 'ANSWERED' | 'TIMED_OUT' | 'FAILED' | 'CANCELLED';

export function buildHandoffAttemptedEvent(
  payload: HandoffPayload,
  outcome: HandoffAttemptOutcome,
  occurredAt: string,
): CoordinatorEvent {
  return {
    type: 'HANDOFF_ATTEMPTED',
    campaign_id: payload.campaignId,
    target_call_id: payload.targetCallId,
    handoff_id: payload.handoffId,
    mode: payload.mode,
    outcome,
    load_id: payload.loadId,
    load_status: payload.loadStatus,
    milestone: payload.milestone,
    escalation_reason: payload.escalationReason,
    occurred_at: occurredAt,
  };
}

export interface HandoffResolvedDetails {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly handoffId: string;
  readonly dispatcherOutcome: DispatcherOutcome;
  readonly occurredAt: string;
}

export function buildHandoffResolvedEvent(
  details: HandoffResolvedDetails,
): CoordinatorEvent {
  return {
    type: 'HANDOFF_RESOLVED',
    campaign_id: details.campaignId,
    target_call_id: details.targetCallId,
    handoff_id: details.handoffId,
    dispatcher_outcome: details.dispatcherOutcome,
    occurred_at: details.occurredAt,
  };
}
