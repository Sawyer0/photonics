import type { EscalationSeverity } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

export function severityDotClass(severity: EscalationSeverity): string {
  return severity === 'RED' ? 'bg-danger' : 'bg-warning';
}

export function severityPillClass(severity: EscalationSeverity): string {
  return severity === 'RED'
    ? 'bg-danger-soft text-danger'
    : 'bg-warning-soft text-warning';
}

export function severityLabel(severity: EscalationSeverity): string {
  return severity === 'RED' ? UI_STRINGS.deskSeverityUrgent : UI_STRINGS.deskSeverityReview;
}

export interface EscalationSeverityBadgeProps {
  readonly severity: EscalationSeverity;
}

export function EscalationSeverityBadge({ severity }: EscalationSeverityBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${severityPillClass(severity)}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${severityDotClass(severity)}`}
        aria-hidden="true"
      />
      {severityLabel(severity)}
    </span>
  );
}
