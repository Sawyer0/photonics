import type { DeskMessage, EscalationQueueItem } from '@swarm-voice/contracts';
import { formatDurationSeconds, formatTimeShort } from '../lib/formatters';
import { UI_STRINGS } from '../strings';
import { LoadStatusBadge, loadStatusFromSeverity } from './LoadStatusBadge';

export interface LiveExtractedFields {
  readonly location: string | null;
  readonly eta: string | null;
  readonly bol: string | null;
  readonly seal: string | null;
  readonly issue: string | null;
}

export const EMPTY_LIVE_FIELDS: LiveExtractedFields = {
  location: null,
  eta: null,
  bol: null,
  seal: null,
  issue: null,
};

interface FieldRow {
  readonly key: keyof LiveExtractedFields;
  readonly label: string;
  readonly numeric: boolean;
}

const FIELD_ROWS: readonly FieldRow[] = [
  { key: 'location', label: UI_STRINGS.deskFieldLocation, numeric: false },
  { key: 'eta', label: UI_STRINGS.deskFieldEta, numeric: true },
  { key: 'bol', label: UI_STRINGS.deskFieldBol, numeric: true },
  { key: 'seal', label: UI_STRINGS.deskFieldSeal, numeric: true },
  { key: 'issue', label: UI_STRINGS.deskFieldIssue, numeric: false },
];

export interface DeskLiveCallProps {
  readonly item: EscalationQueueItem | null;
  readonly messages: readonly DeskMessage[];
  readonly fields: LiveExtractedFields;
  readonly warmTransfer: boolean;
}

const MAX_FEED_LINES = 20;

/** The demo's selling moment: active load, live feed, and extracted fields. */
export function DeskLiveCall({
  item,
  messages,
  fields,
  warmTransfer,
}: DeskLiveCallProps) {
  if (item === null) {
    return (
      <section className="rounded-md border border-line bg-panel p-4">
        <h2 className="text-sm font-semibold uppercase tracking-[0.05em] text-ink-muted">
          {UI_STRINGS.deskLiveTitle}
        </h2>
        <p className="mt-2 text-sm text-ink-muted">{UI_STRINGS.deskLiveNoCall}</p>
      </section>
    );
  }

  const status = warmTransfer
    ? 'EXCEPTION'
    : loadStatusFromSeverity(item.severity);
  const feed = messages.slice(-MAX_FEED_LINES);
  const summary = item.summary ?? item.reason;

  return (
    <section
      aria-label={UI_STRINGS.deskLiveTitle}
      className="overflow-hidden rounded-md border border-line bg-panel"
    >
      <div
        className={`flex min-h-[var(--desk-row-min-h)] flex-wrap items-center gap-x-3 gap-y-1 border-b px-[var(--desk-row-px)] py-[var(--desk-row-py)] transition-colors duration-[180ms] ${
          warmTransfer
            ? 'border-danger/40 bg-danger/10'
            : 'border-line bg-panel'
        }`}
      >
        <span className="inline-flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
          <span
            aria-hidden="true"
            className="desk-live-dot h-1.5 w-1.5 rounded-full bg-ink-muted"
          />
          {UI_STRINGS.deskLiveIndicator}
        </span>
        <span className="text-sm font-semibold text-ink">
          {item.load_id ?? item.call_id}
        </span>
        <span className="text-xs text-ink-muted">{item.driver_name}</span>
        <span className="text-xs text-ink-muted">{item.reason}</span>
        <span className="ml-auto text-xs tabular-nums text-ink-muted">
          {UI_STRINGS.deskWaitLabel} {formatDurationSeconds(item.wait_seconds)}
        </span>
        <LoadStatusBadge status={status} />
      </div>

      {warmTransfer ? (
        <div className="border-b border-danger/30 bg-danger/10 px-[var(--desk-row-px)] py-2">
          <span className="text-2xs font-semibold uppercase tracking-[0.05em] text-danger">
            {UI_STRINGS.deskWarmTransfer}
          </span>
          <p
            className="line-clamp-1 text-sm font-medium text-ink"
            title={summary}
          >
            <span className="text-ink-muted">
              {UI_STRINGS.deskBrokerHears}{' '}
            </span>
            {summary}
          </p>
        </div>
      ) : null}

      <div className="grid lg:grid-cols-12">
        <div className="border-b border-line p-4 lg:col-span-7 lg:border-b-0 lg:border-r">
          <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.deskLiveFeedTitle}
          </h3>
          <ol
            role="log"
            aria-live="polite"
            className="mt-2 flex max-h-60 flex-col gap-2 overflow-y-auto overscroll-contain"
          >
            {feed.length === 0 ? (
              <li className="text-xs text-ink-muted">
                {UI_STRINGS.deskLiveFeedEmpty}
              </li>
            ) : (
              feed.map((message) => (
                <li key={message.id} className="desk-line-in">
                  <div className="flex items-center gap-2 text-2xs uppercase tracking-[0.05em] text-ink-muted">
                    <span className="font-semibold">
                      {message.author === 'AGENT'
                        ? UI_STRINGS.deskThreadSpeakerAgent
                        : UI_STRINGS.deskThreadSpeakerDispatcher}
                    </span>
                    <span className="tabular-nums">
                      {formatTimeShort(message.created_at)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-sm text-ink">{message.body}</p>
                </li>
              ))
            )}
          </ol>
        </div>

        <dl className="grid content-start gap-3 p-4 lg:col-span-5">
          {FIELD_ROWS.map((row) => {
            const value = fields[row.key];
            return (
              <div key={row.key}>
                <dt className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
                  {row.label}
                </dt>
                <dd
                  className={`text-sm ${
                    value === null
                      ? 'text-ink-muted'
                      : row.key === 'issue'
                        ? 'text-danger'
                        : 'text-ink'
                  } ${row.numeric ? 'tabular-nums' : ''}`}
                >
                  {value ?? UI_STRINGS.deskFieldNotReported}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>
  );
}
