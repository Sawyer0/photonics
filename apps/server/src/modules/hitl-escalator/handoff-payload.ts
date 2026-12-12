import { createHash } from 'node:crypto';
import type { EndpointKind, SharedBlackboard } from '@swarm-voice/contracts';

export type HandoffMode = 'studio' | 'tac';
export type DispatcherEndpointKind = EndpointKind | 'unknown';

/**
 * Attributes handed to the receiving Studio Flow. The names are the contract
 * between this server and the Flow, so they are documented in
 * `docs/spikes/agent-connect-handoff.md` and must stay stable.
 */
export interface HandoffPayload {
  readonly handoffId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly loadId: string | null;
  readonly loadStatus: string;
  readonly milestone: string;
  readonly escalationReason: string;
  readonly summary: string;
  readonly mode: HandoffMode;
  readonly dispatcherEndpointKind: DispatcherEndpointKind;
  readonly dispatcherSipDomain: string | null;
}

export interface HandoffSnapshot {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly escalationReason: string;
  readonly blackboard: SharedBlackboard;
  readonly mode: HandoffMode;
  readonly loadId?: string;
  readonly milestone?: string;
  readonly summary?: string;
  readonly dispatcherEndpointKind?: EndpointKind;
  readonly dispatcherSipDomain?: string;
}

const MAX_SUMMARY_LENGTH = 200;

function readFactString(
  facts: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = facts[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Stable across retries so the idempotency claim survives a process restart. */
export function handoffIdFor(
  campaignId: string,
  targetCallId: string,
  escalationReason: string,
): string {
  const digest = createHash('sha256')
    .update(`${campaignId}\u0000${targetCallId}\u0000${escalationReason}`)
    .digest('hex')
    .slice(0, 24);
  return `ho_${digest}`;
}

function truncate(value: string): string {
  return value.length <= MAX_SUMMARY_LENGTH
    ? value
    : `${value.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
}

/**
 * Projects a blackboard snapshot into dispatcher-visible handoff attributes.
 * Verified user facts win over candidate facts because a human confirmed them.
 */
export function buildHandoffPayload(snapshot: HandoffSnapshot): HandoffPayload {
  const candidateFacts = snapshot.blackboard.best_candidate?.facts ?? {};
  const facts: Readonly<Record<string, unknown>> = {
    ...candidateFacts,
    ...snapshot.blackboard.verified_user_facts,
  };
  const loadId = snapshot.loadId ?? readFactString(facts, 'load_id') ?? null;
  const loadStatus = readFactString(facts, 'load_status') ?? 'UNKNOWN';
  const milestone = snapshot.milestone ?? readFactString(facts, 'milestone') ?? 'UNKNOWN';
  const escalationReason = snapshot.escalationReason;
  const summary = truncate(
    snapshot.summary
      ?? `Load ${loadId ?? 'unknown'} is ${loadStatus}: ${escalationReason}`,
  );
  const dispatcherEndpointKind = snapshot.dispatcherEndpointKind ?? 'unknown';
  const dispatcherSipDomain = dispatcherEndpointKind === 'sip'
    ? snapshot.dispatcherSipDomain ?? null
    : null;

  return {
    handoffId: handoffIdFor(snapshot.campaignId, snapshot.targetCallId, escalationReason),
    campaignId: snapshot.campaignId,
    targetCallId: snapshot.targetCallId,
    loadId,
    loadStatus,
    milestone,
    escalationReason,
    summary,
    mode: snapshot.mode,
    dispatcherEndpointKind,
    dispatcherSipDomain,
  };
}
