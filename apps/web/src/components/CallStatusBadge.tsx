import type { CallStatus } from '@swarm-voice/contracts';

const CALL_STATUS_DOT_CLASS: Readonly<Record<CallStatus, string>> = {
  QUEUED: 'bg-ink-muted',
  DIALING: 'bg-accent desk-live-dot',
  RINGING: 'bg-accent desk-live-dot',
  IN_PROGRESS: 'bg-ok desk-live-dot',
  ON_HOLD: 'bg-warning',
  ON_REMOTE_HOLD: 'bg-warning',
  OFFER_EXTRACTED: 'bg-ok',
  AWAITING_USER_INFO: 'bg-warning',
  CALLBACK_SCHEDULED: 'bg-warning',
  COMPLETED: 'bg-ok',
  DECLINED: 'bg-danger',
  FAILED: 'bg-danger',
  ABORTED: 'bg-danger',
};

const CALL_STATUS_BADGE_CLASS: Readonly<Record<CallStatus, string>> = {
  QUEUED: 'bg-raised text-ink-muted',
  DIALING: 'bg-accent-quiet text-accent',
  RINGING: 'bg-accent-quiet text-accent',
  IN_PROGRESS: 'bg-ok-soft text-ok',
  ON_HOLD: 'bg-warning-soft text-warning',
  ON_REMOTE_HOLD: 'bg-warning-soft text-warning',
  OFFER_EXTRACTED: 'bg-ok-soft text-ok',
  AWAITING_USER_INFO: 'bg-warning-soft text-warning',
  CALLBACK_SCHEDULED: 'bg-warning-soft text-warning',
  COMPLETED: 'bg-ok-soft text-ok',
  DECLINED: 'bg-danger-soft text-danger',
  FAILED: 'bg-danger-soft text-danger',
  ABORTED: 'bg-danger-soft text-danger',
};

export const TERMINAL_CALL_STATUSES: ReadonlySet<CallStatus> = new Set([
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
  'CALLBACK_SCHEDULED',
]);

export function formatCallStatus(status: CallStatus): string {
  return status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export interface CallStatusBadgeProps {
  readonly status: CallStatus;
}

export function CallStatusBadge({ status }: CallStatusBadgeProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${CALL_STATUS_BADGE_CLASS[status]}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${CALL_STATUS_DOT_CLASS[status]}`}
      />
      <span>{formatCallStatus(status)}</span>
    </span>
  );
}
