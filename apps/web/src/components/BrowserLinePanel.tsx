import type { BrowserLine, BrowserLineStatus } from '../hooks/use-browser-lines';
import { assertNever } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface BrowserLinePanelProps {
  readonly lines: readonly BrowserLine[];
  readonly adding: boolean;
  readonly apiKeyReady: boolean;
  readonly onAddLine: () => void;
  readonly onAnswerLine: (lineId: string) => void;
  readonly onToggleMute: (lineId: string) => void;
  readonly onHangupLine: (lineId: string) => void;
}

function getLineStatusLabel(status: BrowserLineStatus): string {
  switch (status) {
    case 'INITIALIZING':
      return UI_STRINGS.lineStatusInitializing;
    case 'READY':
      return UI_STRINGS.lineStatusReady;
    case 'RINGING':
      return UI_STRINGS.lineStatusRinging;
    case 'CONNECTED':
      return UI_STRINGS.lineStatusConnected;
    case 'ERROR':
      return UI_STRINGS.lineStatusError;
    default:
      return assertNever(status);
  }
}

function getLineBadgeClasses(status: BrowserLineStatus): string {
  switch (status) {
    case 'READY':
      return 'bg-status-active/20 text-status-active';
    case 'RINGING':
      return 'bg-status-locked/20 text-status-locked';
    case 'CONNECTED':
      return 'bg-status-booked/20 text-status-booked';
    case 'ERROR':
      return 'bg-status-danger/20 text-status-danger';
    case 'INITIALIZING':
      return 'bg-surface-muted text-ink-secondary';
    default:
      return assertNever(status);
  }
}

export function BrowserLinePanel({
  lines,
  adding,
  apiKeyReady,
  onAddLine,
  onAnswerLine,
  onToggleMute,
  onHangupLine,
}: BrowserLinePanelProps) {
  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          {UI_STRINGS.browserLinesTitle}
        </h2>
        <button
          type="button"
          disabled={!apiKeyReady || adding}
          onClick={onAddLine}
          className="rounded-lg border border-accent-primary bg-accent-soft px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-accent-primary disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
        >
          {adding ? UI_STRINGS.addingBrowserLine : UI_STRINGS.addBrowserLine}
        </button>
      </div>

      {lines.length === 0 ? (
        <p className="text-xs text-ink-muted">{UI_STRINGS.noBrowserLines}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {lines.map((line) => (
            <li
              key={line.id}
              className="flex flex-col justify-between gap-2 rounded-lg border border-surface-muted bg-surface-elevated p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-ink-primary">
                  {line.identity}
                </span>
                <span
                  className={`rounded px-2 py-0.5 text-xs font-semibold ${getLineBadgeClasses(line.status)}`}
                >
                  {getLineStatusLabel(line.status)}
                </span>
              </div>

              {line.errorMessage !== null ? (
                <p
                  role="status"
                  aria-live="assertive"
                  className="text-xs text-status-danger"
                >
                  {line.errorMessage}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                {line.status === 'RINGING' ? (
                  <button
                    type="button"
                    onClick={() => onAnswerLine(line.id)}
                    className="rounded bg-status-active px-2.5 py-1 text-xs font-semibold text-surface-canvas focus:outline-none focus:ring-2 focus:ring-accent-primary"
                  >
                    {UI_STRINGS.lineAnswer}
                  </button>
                ) : null}

                {line.status === 'CONNECTED' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onToggleMute(line.id)}
                      className="rounded border border-surface-muted bg-surface-panel px-2.5 py-1 text-xs font-medium text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
                    >
                      {line.muted ? UI_STRINGS.lineUnmute : UI_STRINGS.lineMute}
                    </button>
                    <button
                      type="button"
                      onClick={() => onHangupLine(line.id)}
                      className="rounded bg-status-danger px-2.5 py-1 text-xs font-semibold text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
                    >
                      {UI_STRINGS.lineHangup}
                    </button>
                  </>
                ) : null}

                {line.muted ? (
                  <span className="rounded bg-surface-muted px-2 py-0.5 text-xs text-ink-secondary">
                    {UI_STRINGS.lineMutedBadge}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
