import { loadStatusBadgeClass } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface FreightStatusCounts {
  readonly GREEN: number;
  readonly YELLOW: number;
  readonly RED: number;
}

export interface FreightStatusStripProps {
  readonly counts: FreightStatusCounts | null;
}

const COUNT_LABELS: Readonly<
  Record<keyof FreightStatusCounts, string>
> = {
  GREEN: UI_STRINGS.freightGreenCount,
  YELLOW: UI_STRINGS.freightYellowCount,
  RED: UI_STRINGS.freightRedCount,
};

export function FreightStatusStrip({ counts }: FreightStatusStripProps) {
  if (counts === null) {
    return null;
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-surface-muted bg-surface-panel px-3 py-2"
    >
      <span className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.freightBoardTitle}
      </span>
      {(Object.keys(COUNT_LABELS) as Array<keyof FreightStatusCounts>).map(
        (status) => (
          <span
            key={status}
            className={`rounded px-2 py-0.5 text-xs font-semibold ${loadStatusBadgeClass(status)}`}
          >
            {COUNT_LABELS[status]} {counts[status]}
          </span>
        ),
      )}
    </div>
  );
}
