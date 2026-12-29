import { PhoneForwarded, Voicemail, XCircle } from 'lucide-react';
import type { DeskFollowupItem, DeskFollowupsResponse } from '@swarm-voice/contracts';
import { formatTimeShort } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskFollowupsPanelProps {
  readonly followups: DeskFollowupsResponse;
  readonly busy: boolean;
  readonly onCancelCallback: (timerId: string) => void;
}

function statusBadgeClass(status: DeskFollowupItem['status']): string {
  if (status === 'PENDING') return 'bg-warning-soft text-warning';
  if (status === 'COMPLETED') return 'bg-ok-soft text-ok';
  return 'bg-raised text-ink-muted';
}

export function DeskFollowupsPanel({
  followups,
  busy,
  onCancelCallback,
}: DeskFollowupsPanelProps) {
  return (
    <section className="flex flex-1 flex-col gap-6 p-5 sm:p-6">
      <div>
        <h2 className="text-base font-semibold tracking-tight text-ink">
          {UI_STRINGS.deskFollowupsTitle}
        </h2>
        <p className="mt-0.5 text-xs text-ink-muted">
          {UI_STRINGS.deskFollowupsSubtitle}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <PhoneForwarded aria-hidden="true" size={14} className="text-accent" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-2">
              {UI_STRINGS.deskCallbacksTitle}
            </h3>
            <span className="rounded-full bg-raised px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
              {followups.callbacks.length}
            </span>
          </div>

          {followups.callbacks.length === 0 ? (
            <div className="rounded-lg border border-line bg-panel px-4 py-8 text-center text-xs text-ink-muted">
              {UI_STRINGS.deskCallbacksEmpty}
            </div>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
              {followups.callbacks.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-ink">
                        {item.driver_name}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(item.status)}`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-2">{item.summary}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                      <span className="font-mono">{item.phone_e164}</span>
                      {item.load_id !== null ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{item.load_id}</span>
                        </>
                      ) : null}
                      {item.scheduled_at !== null ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {formatTimeShort(item.scheduled_at)}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {item.status === 'PENDING' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onCancelCallback(item.id)}
                      className="desk-btn inline-flex h-8 shrink-0 items-center gap-1 rounded-sm border border-line bg-raised px-2.5 text-xs font-medium text-danger hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                    >
                      <XCircle aria-hidden="true" size={13} strokeWidth={1.75} />
                      <span>{UI_STRINGS.deskCancelRetry}</span>
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Voicemail aria-hidden="true" size={14} className="text-accent" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-2">
              {UI_STRINGS.deskVoicemailsTitle}
            </h3>
            <span className="rounded-full bg-raised px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
              {followups.voicemails.length}
            </span>
          </div>

          {followups.voicemails.length === 0 ? (
            <div className="rounded-lg border border-line bg-panel px-4 py-8 text-center text-xs text-ink-muted">
              {UI_STRINGS.deskVoicemailsEmpty}
            </div>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
              {followups.voicemails.map((item) => (
                <li key={item.id} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">
                      {item.driver_name}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-ink-muted">
                      {formatTimeShort(item.occurred_at)}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink-2">
                    {item.summary}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                    <span className="font-mono">{item.phone_e164}</span>
                    {item.load_id !== null ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{item.load_id}</span>
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
