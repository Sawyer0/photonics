import type { CommitAuthority, SharedBlackboard } from '@swarm-voice/contracts';
import { formatBlackboardVersion } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface BlackboardHeaderProps {
  readonly blackboard: SharedBlackboard | null;
  readonly commitAuthority: CommitAuthority | null;
  readonly streamConnected: boolean;
  readonly cancelling: boolean;
  readonly approving: boolean;
  readonly onCancelSwarm: () => void;
  readonly onApproveCandidate: (targetCallId: string) => void;
}

export function BlackboardHeader({
  blackboard,
  commitAuthority,
  streamConnected,
  cancelling,
  approving,
  onCancelSwarm,
  onApproveCandidate,
}: BlackboardHeaderProps) {
  if (blackboard === null) {
    return (
      <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
        <p className="text-sm text-ink-muted">{UI_STRINGS.noActiveSwarm}</p>
      </section>
    );
  }

  const isLocked = blackboard.lock_state.status === 'LOCKED';
  const verifiedEntries = Object.entries(blackboard.verified_user_facts);
  const bestCandidate = blackboard.best_candidate;

  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
            {UI_STRINGS.blackboardTitle}
          </h2>
          <span className="rounded bg-surface-elevated px-2 py-0.5 font-mono text-xs text-ink-primary">
            {formatBlackboardVersion(blackboard.blackboard_version)}
          </span>
          <span className="rounded bg-accent-soft px-2 py-0.5 text-xs font-semibold text-ink-primary">
            {blackboard.status}
          </span>
          <span
            role="status"
            aria-live="polite"
            className={`rounded px-2 py-0.5 text-xs font-semibold ${
              isLocked
                ? 'bg-status-locked/20 text-status-locked'
                : 'bg-surface-muted text-ink-secondary'
            }`}
          >
            {isLocked ? UI_STRINGS.lockLocked : UI_STRINGS.lockUnlocked}
          </span>
          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              streamConnected
                ? 'bg-status-active/20 text-status-active'
                : 'bg-surface-muted text-ink-muted'
            }`}
          >
            {streamConnected
              ? UI_STRINGS.streamConnected
              : UI_STRINGS.streamDisconnected}
          </span>
        </div>

        <button
          type="button"
          disabled={cancelling || blackboard.status === 'CANCELLED'}
          onClick={onCancelSwarm}
          className="rounded-lg bg-status-danger px-3 py-1.5 text-xs font-semibold text-ink-primary hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
        >
          {cancelling ? UI_STRINGS.cancellingSwarm : UI_STRINGS.cancelSwarm}
        </button>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-surface-muted bg-surface-elevated p-3">
          <p className="text-xs text-ink-muted">{UI_STRINGS.bestCandidateLabel}</p>
          <p className="mt-1 text-sm font-semibold text-ink-primary">
            {bestCandidate !== null
              ? `${bestCandidate.target_name} (${bestCandidate.score})`
              : UI_STRINGS.noBestCandidate}
          </p>
          {commitAuthority === 'REQUIRE_USER_APPROVAL' &&
          bestCandidate !== null ? (
            <button
              type="button"
              disabled={
                approving ||
                blackboard.status === 'BOOKED' ||
                blackboard.status === 'CANCELLED' ||
                blackboard.status === 'FAILED'
              }
              onClick={() => onApproveCandidate(bestCandidate.target_call_id)}
              className="mt-2 rounded-md bg-accent-primary px-2.5 py-1 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
            >
              {approving ? UI_STRINGS.approvingCandidate : UI_STRINGS.approveCandidate}
            </button>
          ) : null}
        </div>

        <div className="rounded-lg border border-surface-muted bg-surface-elevated p-3">
          <p className="text-xs text-ink-muted">{UI_STRINGS.activeCallsLabel}</p>
          <p className="mt-1 text-sm font-semibold text-ink-primary">
            {blackboard.active_call_count}
          </p>
        </div>

        <div className="rounded-lg border border-surface-muted bg-surface-elevated p-3">
          <p className="text-xs text-ink-muted">{UI_STRINGS.verifiedFactsLabel}</p>
          <p className="mt-1 truncate text-xs text-ink-primary">
            {verifiedEntries.length > 0
              ? verifiedEntries.map(([k, v]) => `${k}: ${String(v)}`).join(', ')
              : UI_STRINGS.noFactsYet}
          </p>
        </div>
      </div>
    </section>
  );
}
