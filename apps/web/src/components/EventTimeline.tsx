import type { CoordinatorEvent } from '@swarm-voice/contracts';
import { formatTimeShort } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface EventTimelineProps {
  readonly events: readonly CoordinatorEvent[];
}

export function EventTimeline({ events }: EventTimelineProps) {
  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.timelineSectionTitle}
      </h2>

      {events.length === 0 ? (
        <p className="text-xs text-ink-muted">{UI_STRINGS.noEventsYet}</p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {events.map((event, index) => (
            <li
              key={`${event.type}-${event.occurred_at}-${index}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-surface-muted bg-surface-elevated px-3 py-2 text-xs"
            >
              <span className="font-mono font-semibold text-ink-primary">
                {event.type}
              </span>
              <span className="font-mono text-ink-muted">
                {formatTimeShort(event.occurred_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
