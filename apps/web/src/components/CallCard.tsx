import { LoadStatusSchema, type CallCheckpoint } from '@swarm-voice/contracts';
import type { TranscriptLine } from '../hooks/use-swarm-stream';
import { formatEta, loadStatusBadgeClass } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface CallCardProps {
  readonly call: CallCheckpoint;
  readonly isLockHolder: boolean;
  readonly transcripts: readonly TranscriptLine[];
  readonly takingOver: boolean;
  readonly onTakeover: (callId: string) => void;
}

interface LoadField {
  readonly key: string;
  readonly label: string;
  readonly display: string;
}

const LOAD_FIELD_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['milestone', UI_STRINGS.freightMilestoneLabel],
  ['current_city', UI_STRINGS.freightCurrentCityLabel],
  ['eta_iso', UI_STRINGS.freightEtaLabel],
  ['bol_number', UI_STRINGS.freightBolLabel],
  ['seal_status', UI_STRINGS.freightSealLabel],
];

function readLoadFields(facts: Record<string, unknown>): readonly LoadField[] {
  const fields: LoadField[] = [];
  for (const [key, label] of LOAD_FIELD_LABELS) {
    const raw = facts[key];
    const display = key === 'eta_iso' ? formatEta(raw) : displayFact(raw);
    if (display !== null) {
      fields.push({ key, label, display });
    }
  }
  return fields;
}

function displayFact(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  return String(raw);
}

export function CallCard({
  call,
  isLockHolder,
  transcripts,
  takingOver,
  onTakeover,
}: CallCardProps) {
  const factEntries = Object.entries(call.facts);
  const parsedLoadStatus = LoadStatusSchema.safeParse(call.facts['load_status']);
  const loadStatus = parsedLoadStatus.success ? parsedLoadStatus.data : null;
  const loadFields = readLoadFields(call.facts);

  return (
    <article className="flex flex-col justify-between gap-3 rounded-xl border border-surface-muted bg-surface-panel p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink-primary">
            {call.target_name}
          </h3>
          <p className="font-mono text-xs text-ink-muted">{call.target_phone}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {loadStatus !== null ? (
            <span
              className={`rounded px-2 py-0.5 text-xs font-semibold ${loadStatusBadgeClass(loadStatus)}`}
            >
              {UI_STRINGS.freightLoadStatusLabel}: {loadStatus}
            </span>
          ) : null}
          {isLockHolder ? (
            <span className="rounded bg-status-locked/20 px-2 py-0.5 text-xs font-semibold text-status-locked">
              {UI_STRINGS.lockLocked}
            </span>
          ) : null}
          <span className="rounded bg-surface-elevated px-2 py-0.5 text-xs font-semibold text-ink-primary">
            {call.status}
          </span>
        </div>
      </div>

      <div className="text-xs text-ink-secondary">
        <span>
          {UI_STRINGS.counterpartyLabel}: {call.counterparty_type}
        </span>
      </div>

      <div className="rounded-lg border border-surface-muted bg-surface-elevated p-2.5">
        <p className="mb-1 text-xs font-medium text-ink-muted">
          {UI_STRINGS.freightLoadFieldsTitle}
        </p>
        {loadFields.length === 0 ? (
          <p className="text-xs text-ink-muted">{UI_STRINGS.freightNoLoadFacts}</p>
        ) : (
          <ul className="space-y-1 text-xs text-ink-primary">
            {loadFields.map((field) => (
              <li key={field.key} className="flex justify-between gap-2">
                <span className="font-mono text-ink-secondary">{field.label}</span>
                <span>{field.display}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-lg border border-surface-muted bg-surface-elevated p-2.5">
        <p className="mb-1 text-xs font-medium text-ink-muted">
          {UI_STRINGS.factsLabel}
        </p>
        {factEntries.length === 0 ? (
          <p className="text-xs text-ink-muted">{UI_STRINGS.noFactsYet}</p>
        ) : (
          <ul className="space-y-1 text-xs text-ink-primary">
            {factEntries.map(([key, value]) => (
              <li key={key} className="flex justify-between gap-2">
                <span className="font-mono text-ink-secondary">{key}</span>
                <span>{String(value)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {transcripts.length > 0 ? (
        <details className="rounded-lg bg-surface-canvas p-2 text-xs text-ink-secondary">
          <summary className="cursor-pointer font-semibold text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary">
            {UI_STRINGS.freightTranscriptOpen}
          </summary>
          <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {transcripts.map((line, index) => (
              <p key={`${line.occurredAt}-${index}`}>
                <span className="font-semibold text-ink-primary">
                  {line.speaker}:
                </span>{' '}
                {line.text}
              </p>
            ))}
          </div>
        </details>
      ) : null}

      <button
        type="button"
        disabled={
          takingOver ||
          call.status === 'COMPLETED' ||
          call.status === 'FAILED' ||
          call.status === 'ABORTED'
        }
        onClick={() => onTakeover(call.target_call_id)}
        className="w-full rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
      >
        {takingOver ? UI_STRINGS.takingOverButton : UI_STRINGS.takeoverButton}
      </button>
    </article>
  );
}
