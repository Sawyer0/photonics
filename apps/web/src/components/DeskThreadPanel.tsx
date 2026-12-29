import { useId, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Phone, PhoneOff, Send } from 'lucide-react';
import type {
  DeskMessage,
  DeskMessageDelivery,
  EscalationQueueItem,
} from '@swarm-voice/contracts';
import { formatDurationSeconds, formatTimeShort } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskThreadPanelProps {
  readonly item: EscalationQueueItem | null;
  readonly messages: readonly DeskMessage[];
  readonly canJoin: boolean;
  readonly canLeave: boolean;
  readonly joined: boolean;
  readonly busy: boolean;
  readonly onJoin: () => void;
  readonly onLeave: () => void;
  readonly onPostNote: (body: string) => Promise<DeskMessageDelivery | void>;
  readonly onBack?: () => void;
  readonly sidebarCollapsed?: boolean;
}

function severityPillClass(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED'
    ? 'bg-danger-soft text-danger'
    : 'bg-warning-soft text-warning';
}

function severityDotClass(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED' ? 'bg-danger' : 'bg-warning';
}

function severityLabel(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED' ? UI_STRINGS.deskSeverityUrgent : UI_STRINGS.deskSeverityReview;
}

export function DeskThreadPanel({
  item,
  messages,
  canJoin,
  canLeave,
  joined,
  busy,
  onJoin,
  onLeave,
  onPostNote,
  onBack,
  sidebarCollapsed = false,
}: DeskThreadPanelProps) {
  const [draft, setDraft] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [deliveryNotice, setDeliveryNotice] = useState<string | null>(null);
  const noteInputId = useId();

  if (!item) {
    return (
      <div className="flex min-h-[240px] items-center justify-center px-6 py-12 text-center">
        <p className="text-sm text-ink-muted">{UI_STRINGS.deskSelectItem}</p>
      </div>
    );
  }

  const displayName = item.driver_name ?? item.load_id ?? item.call_id;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setNoteError(null);
    setDeliveryNotice(null);
    try {
      const deliveredVia = await onPostNote(body);
      setDraft('');
      if (deliveredVia === 'voice') {
        setDeliveryNotice(UI_STRINGS.deskDeliveredVoice);
      } else if (deliveredVia === 'sms') {
        setDeliveryNotice(UI_STRINGS.deskDeliveredSms);
      } else if (deliveredVia === 'note_only') {
        setDeliveryNotice(UI_STRINGS.deskDeliveredNote);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : UI_STRINGS.deskActionFailed;
      setNoteError(message);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-4 py-3.5 sm:px-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                aria-expanded={!sidebarCollapsed}
                aria-label={sidebarCollapsed ? UI_STRINGS.deskShowQueue : UI_STRINGS.deskHideQueue}
                className="desk-btn -ml-1.5 mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-ink-2 hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {sidebarCollapsed ? (
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-base font-semibold text-ink">{displayName}</h3>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${severityPillClass(item.severity)}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${severityDotClass(item.severity)}`}
                    aria-hidden="true"
                  />
                  {severityLabel(item.severity)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                {item.load_id && <span className="tabular-nums">{item.load_id}</span>}
                {item.load_id && <span aria-hidden="true">·</span>}
                <span className="tabular-nums">
                  {UI_STRINGS.deskWaitLabel} {formatDurationSeconds(item.wait_seconds)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {canJoin && (
              <button
                type="button"
                disabled={busy}
                onClick={onJoin}
                className="desk-btn inline-flex items-center gap-1.5 rounded-sm bg-accent px-3.5 py-2 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:opacity-50"
              >
                <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? UI_STRINGS.deskJoining : UI_STRINGS.deskJoin}
              </button>
            )}
            {canLeave && (
              <button
                type="button"
                disabled={busy}
                onClick={onLeave}
                className="desk-btn inline-flex items-center gap-1.5 rounded-sm bg-danger px-3.5 py-2 text-xs font-medium text-on-accent hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:opacity-50"
              >
                <PhoneOff className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? UI_STRINGS.deskLeaving : UI_STRINGS.deskLeave}
              </button>
            )}
          </div>
        </div>

        {joined && (
          <div
            role="status"
            aria-live="polite"
            className="mt-3 flex items-center gap-2 rounded-sm bg-ok-soft px-3 py-1.5 text-xs font-medium text-ok"
          >
            <span className="desk-live-dot h-2 w-2 rounded-full bg-ok" aria-hidden="true" />
            <span>{UI_STRINGS.deskJoined}</span>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
        <section>
          <h4 className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            {UI_STRINGS.deskReasonLabel}
          </h4>
          <p className="mt-1 text-sm leading-relaxed text-ink-2">{item.reason}</p>
        </section>

        <section>
          <h4 className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            {UI_STRINGS.deskActivityLabel}
          </h4>
          {messages.length === 0 ? (
            <p className="mt-2 text-xs text-ink-muted">{UI_STRINGS.deskThreadEmpty}</p>
          ) : (
            <ol className="mt-3 space-y-4 border-l-2 border-line pl-4">
              {messages.map((msg) => (
                <li key={msg.id} className="space-y-1">
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-semibold text-ink">{msg.author}</span>
                    <span className="tabular-nums text-ink-muted">
                      {formatTimeShort(msg.created_at)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-2">
                    {msg.body}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        className="border-t border-line px-4 py-3.5 sm:px-5"
      >
        <label htmlFor={noteInputId} className="sr-only">
          {UI_STRINGS.deskNotePlaceholder}
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id={noteInputId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={UI_STRINGS.deskNotePlaceholder}
            rows={2}
            className="desk-input min-h-[44px] flex-1 resize-none rounded-sm border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-muted"
          />
          <button
            type="submit"
            disabled={busy || draft.trim().length === 0}
            className="desk-btn inline-flex h-[44px] shrink-0 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {UI_STRINGS.deskPostNote}
          </button>
        </div>
        {deliveryNotice && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-ink-muted">
            {deliveryNotice}
          </p>
        )}
        {noteError && (
          <p role="alert" className="mt-2 text-xs text-danger">
            {noteError}
          </p>
        )}
      </form>
    </div>
  );
}
