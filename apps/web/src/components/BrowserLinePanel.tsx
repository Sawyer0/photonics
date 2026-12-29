import { Mic, MicOff, Phone, PhoneOff, Plus, Trash2 } from 'lucide-react';
import {
  MAX_BROWSER_LINES,
  type BrowserLine,
  type BrowserLineStatus,
} from '../hooks/use-browser-lines';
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
  readonly onRemoveLine?: (lineId: string) => void;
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
    case 'CONNECTED':
      return 'bg-ok-soft text-ok';
    case 'RINGING':
      return 'bg-warning-soft text-warning';
    case 'ERROR':
      return 'bg-danger-soft text-danger';
    case 'INITIALIZING':
      return 'bg-raised text-ink-muted';
    default:
      return assertNever(status);
  }
}

function getLineDotClasses(status: BrowserLineStatus): string {
  switch (status) {
    case 'READY':
      return 'bg-ok';
    case 'CONNECTED':
      return 'bg-ok desk-live-dot';
    case 'RINGING':
      return 'bg-warning desk-live-dot';
    case 'ERROR':
      return 'bg-danger';
    case 'INITIALIZING':
      return 'bg-ink-muted';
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
  onRemoveLine,
}: BrowserLinePanelProps) {
  const atLimit = lines.length >= MAX_BROWSER_LINES;

  return (
    <section className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {UI_STRINGS.browserLinesTitle}
          </h2>
          <span className="rounded-full bg-raised px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-muted">
            {lines.length} / {MAX_BROWSER_LINES}
          </span>
        </div>
        <button
          type="button"
          disabled={!apiKeyReady || adding || atLimit}
          onClick={onAddLine}
          className="desk-btn inline-flex h-9 items-center gap-1.5 rounded-sm bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus aria-hidden="true" size={14} strokeWidth={2} />
          <span>
            {adding
              ? UI_STRINGS.addingBrowserLine
              : atLimit
                ? UI_STRINGS.maxBrowserLinesReached
                : UI_STRINGS.addBrowserLine}
          </span>
        </button>
      </div>

      {lines.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-line bg-panel px-6 py-12 text-center">
          <p className="max-w-xs text-xs leading-relaxed text-ink-muted">
            {UI_STRINGS.noBrowserLines}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
          {lines.map((line) => (
            <li
              key={line.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-mono text-xs font-medium text-ink">
                    {line.identity}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${getLineBadgeClasses(line.status)}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${getLineDotClasses(line.status)}`}
                    />
                    {getLineStatusLabel(line.status)}
                  </span>
                  {line.muted ? (
                    <span className="rounded-full bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-2">
                      {UI_STRINGS.lineMutedBadge}
                    </span>
                  ) : null}
                </div>
                {line.errorMessage !== null ? (
                  <p
                    role="status"
                    aria-live="assertive"
                    className="text-xs text-danger"
                  >
                    {line.errorMessage}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {line.status === 'RINGING' ? (
                  <button
                    type="button"
                    onClick={() => onAnswerLine(line.id)}
                    className="desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-ok px-3 text-xs font-medium text-on-accent hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Phone aria-hidden="true" size={13} strokeWidth={1.75} />
                    <span>{UI_STRINGS.lineAnswer}</span>
                  </button>
                ) : null}

                {line.status === 'CONNECTED' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onToggleMute(line.id)}
                      className="desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-raised px-2.5 text-xs font-medium text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      {line.muted ? (
                        <MicOff aria-hidden="true" size={13} strokeWidth={1.75} />
                      ) : (
                        <Mic aria-hidden="true" size={13} strokeWidth={1.75} />
                      )}
                      <span>{line.muted ? UI_STRINGS.lineUnmute : UI_STRINGS.lineMute}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onHangupLine(line.id)}
                      className="desk-btn inline-flex h-8 items-center gap-1.5 rounded-sm bg-danger px-2.5 text-xs font-medium text-on-accent hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <PhoneOff aria-hidden="true" size={13} strokeWidth={1.75} />
                      <span>{UI_STRINGS.lineHangup}</span>
                    </button>
                  </>
                ) : null}

                {onRemoveLine ? (
                  <button
                    type="button"
                    onClick={() => onRemoveLine(line.id)}
                    aria-label={`${UI_STRINGS.lineRemove} ${line.identity}`}
                    className="desk-btn inline-flex h-8 w-8 items-center justify-center rounded-sm text-ink-muted hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Trash2 aria-hidden="true" size={14} strokeWidth={1.75} />
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
