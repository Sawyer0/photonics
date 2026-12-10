import type { NearMissSummary } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

export interface NearMissCardProps {
  readonly nearMisses: readonly NearMissSummary[];
  readonly approvalEnabled: boolean;
  readonly approvingCallId: string | null;
  readonly onApprove: (targetCallId: string, constraintField: string) => void;
}

export function NearMissCard({
  nearMisses,
  approvalEnabled,
  approvingCallId,
  onApprove,
}: NearMissCardProps) {
  if (nearMisses.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-status-locked/40 bg-surface-panel p-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.nearMissSectionTitle}
      </h2>
      <ul className="mt-3 space-y-2">
        {nearMisses.map((nearMiss) => {
          const singleViolation =
            nearMiss.violations.length === 1 ? nearMiss.violations[0] : undefined;
          const approving = approvingCallId === nearMiss.target_call_id;
          return (
            <li
              key={nearMiss.target_call_id}
              className="rounded-lg border border-surface-muted bg-surface-elevated p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink-primary">
                  {nearMiss.target_name}
                </p>
                <span className="rounded bg-status-locked/20 px-2 py-0.5 text-xs font-semibold text-status-locked">
                  {UI_STRINGS.nearMissFailedConstraints(
                    nearMiss.failed_constraint_count,
                  )}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                {UI_STRINGS.nearMissDeltaLabel}:{' '}
                {nearMiss.normalized_violation_sum.toFixed(3)}
              </p>
              <ul className="mt-2 space-y-1 text-xs text-ink-secondary">
                {nearMiss.violations.map((violation) => (
                  <li key={`${violation.field}:${violation.operator}`}>
                    {violation.field} {violation.operator}{' '}
                    {String(violation.expected)} (got {String(violation.actual)})
                  </li>
                ))}
              </ul>
              {nearMiss.caveats.length > 0 ? (
                <p className="mt-2 text-xs text-status-locked">
                  {nearMiss.caveats.join('; ')}
                </p>
              ) : null}
              {approvalEnabled && singleViolation !== undefined ? (
                <button
                  type="button"
                  disabled={approving}
                  onClick={() =>
                    onApprove(nearMiss.target_call_id, singleViolation.field)
                  }
                  className="mt-2 rounded-md bg-accent-primary px-2.5 py-1 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
                >
                  {approving
                    ? UI_STRINGS.nearMissApproving
                    : UI_STRINGS.nearMissApprove}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
