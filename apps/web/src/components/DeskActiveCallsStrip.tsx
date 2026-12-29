import { useId, useState, type FormEvent } from 'react';
import { PhoneOff, Send } from 'lucide-react';
import type { CallStatus, CheckinRound } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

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

function formatCallStatus(status: CallStatus): string {
  return status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export interface DeskActiveCallsStripProps {
  readonly activeRound: CheckinRound;
  readonly busy: boolean;
  readonly onEndCall: (targetCallId: string) => void;
  readonly onRelayToCalls: (targetCallIds: readonly string[], message: string) => Promise<number>;
}

export function DeskActiveCallsStrip({
  activeRound,
  busy,
  onEndCall,
  onRelayToCalls,
}: DeskActiveCallsStripProps) {
  const [relayDraft, setRelayDraft] = useState('');
  const [relayFeedback, setRelayFeedback] = useState<string | null>(null);
  const [deselectedCallIds, setDeselectedCallIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const relayInputId = useId();

  const liveTargets = activeRound.targets.filter(
    (target) => !TERMINAL_CALL_STATUSES.has(target.call_status),
  );
  if (liveTargets.length === 0) {
    return null;
  }

  const selectedLiveIds = liveTargets
    .map((t) => t.target_call_id)
    .filter((id) => !deselectedCallIds.has(id));

  const toggleCall = (callId: string) => {
    setDeselectedCallIds((prev) => {
      const next = new Set(prev);
      if (next.has(callId)) {
        next.delete(callId);
      } else {
        next.add(callId);
      }
      return next;
    });
  };

  const handleRelaySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = relayDraft.trim();
    if (message.length === 0 || selectedLiveIds.length === 0) return;
    setRelayFeedback(null);
    void onRelayToCalls(selectedLiveIds, message)
      .then((count) => {
        setRelayDraft('');
        setRelayFeedback(
          count > 0 ? UI_STRINGS.deskRelaySent(count) : UI_STRINGS.deskRelayNoneLive,
        );
      })
      .catch(() => {
        setRelayFeedback(UI_STRINGS.deskActionFailed);
      });
  };

  return (
    <section className="border-b border-line bg-raised/40 px-5 py-4 sm:px-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="desk-live-dot h-2 w-2 rounded-full bg-ok" />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink">
            {UI_STRINGS.deskOnPhoneTitle}
          </h3>
          <span className="rounded-full bg-panel px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
            {liveTargets.length}
          </span>
        </div>
      </div>

      <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
        {liveTargets.map((target) => {
          const checked = !deselectedCallIds.has(target.target_call_id);
          return (
            <li
              key={target.target_call_id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleCall(target.target_call_id)}
                  className="h-4 w-4 rounded border-line accent-accent"
                />
                <span className="truncate text-sm font-medium text-ink">
                  {target.driver_name}
                </span>
              </label>

              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${CALL_STATUS_BADGE_CLASS[target.call_status]}`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${CALL_STATUS_DOT_CLASS[target.call_status]}`}
                  />
                  <span>{formatCallStatus(target.call_status)}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onEndCall(target.target_call_id)}
                  aria-label={UI_STRINGS.deskEndCallLabel(target.driver_name)}
                  className="desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-danger-soft px-2.5 text-xs font-medium text-danger hover:bg-danger hover:text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger disabled:opacity-50"
                >
                  <PhoneOff aria-hidden="true" size={13} strokeWidth={1.75} />
                  <span>{UI_STRINGS.deskEndCall}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <form onSubmit={handleRelaySubmit} className="mt-3 flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <label htmlFor={relayInputId} className="sr-only">
            {UI_STRINGS.deskRelayPlaceholder}
          </label>
          <input
            id={relayInputId}
            type="text"
            value={relayDraft}
            onChange={(event) => setRelayDraft(event.target.value)}
            placeholder={UI_STRINGS.deskRelayPlaceholder}
            className="desk-input h-9 min-w-0 flex-1 rounded-sm border border-line bg-panel px-3 text-xs text-ink placeholder:text-ink-muted"
          />
          <button
            type="submit"
            disabled={busy || relayDraft.trim().length === 0 || selectedLiveIds.length === 0}
            className="desk-btn inline-flex h-9 shrink-0 items-center gap-1.5 rounded-sm bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send aria-hidden="true" size={13} strokeWidth={1.75} />
            <span>{busy ? UI_STRINGS.deskRelaySending : UI_STRINGS.deskRelayButton}</span>
          </button>
        </div>
        {relayFeedback !== null ? (
          <p role="status" aria-live="polite" className="text-xs text-ink-muted">
            {relayFeedback}
          </p>
        ) : null}
      </form>
    </section>
  );
}
