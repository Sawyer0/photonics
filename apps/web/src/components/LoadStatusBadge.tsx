import type { EscalationSeverity } from '@swarm-voice/contracts';
import { Check, OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export type LoadStatus = 'ON_TRACK' | 'AT_RISK' | 'EXCEPTION';

interface StatusVisual {
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly className: string;
}

const STATUS_VISUALS: Readonly<Record<LoadStatus, StatusVisual>> = {
  ON_TRACK: {
    label: UI_STRINGS.deskStatusOnTrack,
    Icon: Check,
    className: 'text-ink-muted',
  },
  AT_RISK: {
    label: UI_STRINGS.deskStatusAtRisk,
    Icon: TriangleAlert,
    className: 'border border-warning/30 bg-warning/10 text-warning',
  },
  EXCEPTION: {
    label: UI_STRINGS.deskStatusException,
    Icon: OctagonAlert,
    className: 'border border-danger/30 bg-danger/10 text-danger',
  },
};

/** Queue severity maps onto the same three load states the board shows. */
export function loadStatusFromSeverity(
  severity: EscalationSeverity,
): LoadStatus {
  return severity === 'RED' ? 'EXCEPTION' : 'AT_RISK';
}

export interface LoadStatusBadgeProps {
  readonly status: LoadStatus;
}

/** Color is never alone: every state carries its icon and text label. */
export function LoadStatusBadge({ status }: LoadStatusBadgeProps) {
  const visual = STATUS_VISUALS[status];
  const Icon = visual.Icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-[0.05em] ${visual.className}`}
    >
      <Icon aria-hidden="true" size={12} strokeWidth={1.5} />
      {visual.label}
    </span>
  );
}
