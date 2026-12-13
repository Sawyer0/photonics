import type { EscalationQueueItem } from '@swarm-voice/contracts';
import { ListBox, ListBoxItem } from 'react-aria-components';
import { formatDurationSeconds } from '../lib/formatters';
import { UI_STRINGS } from '../strings';
import { LoadStatusBadge, loadStatusFromSeverity } from './LoadStatusBadge';

export interface DeskQueueProps {
  readonly items: readonly EscalationQueueItem[];
  readonly selectedId: string | null;
  readonly onSelect: (itemId: string) => void;
}

function itemLabel(item: EscalationQueueItem): string {
  return `${item.driver_name ?? item.call_id} ${item.severity}`;
}

/** Ranked queue as a single-select list, so keyboard and screen readers work. */
export function DeskQueue({ items, selectedId, onSelect }: DeskQueueProps) {
  if (items.length === 0) {
    return (
      <p className="rounded-md border border-line bg-panel p-4 text-sm text-ink-muted">
        {UI_STRINGS.deskEmptyQueue}
      </p>
    );
  }
  return (
    <ListBox
      aria-label={UI_STRINGS.deskSectionTitle}
      selectionMode="single"
      selectedKeys={selectedId === null ? [] : [selectedId]}
      onSelectionChange={(keys) => {
        for (const key of keys) {
          if (typeof key === 'string') {
            onSelect(key);
            break;
          }
        }
      }}
      className="flex flex-col gap-2 outline-none"
    >
      {items.map((item) => (
        <ListBoxItem
          key={item.id}
          id={item.id}
          textValue={itemLabel(item)}
          className={({ isSelected, isFocusVisible }) =>
            `group min-h-[var(--desk-row-min-h)] cursor-pointer rounded-sm border px-[var(--desk-row-px)] py-[var(--desk-row-py)] outline-none transition-colors duration-[120ms] ${
              isSelected
                ? 'border-accent bg-raised'
                : 'border-line bg-panel hover:bg-raised'
            } ${isFocusVisible ? 'ring-2 ring-accent ring-offset-2 ring-offset-canvas' : ''}`
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <LoadStatusBadge status={loadStatusFromSeverity(item.severity)} />
            {item.position !== null ? (
              <span className="text-2xs tabular-nums text-ink-muted">
                {UI_STRINGS.deskPositionLabel(item.position)}
              </span>
            ) : null}
            <span className="text-sm font-semibold text-ink">
              {item.driver_name ?? item.call_id}
            </span>
            {item.load_id !== null ? (
              <span className="text-xs text-ink-muted">{item.load_id}</span>
            ) : null}
            {item.timeout_count > 0 ? (
              <span className="rounded-xs border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-[0.05em] text-warning">
                {UI_STRINGS.deskTimeoutMark(item.timeout_count)}
              </span>
            ) : null}
            <span className="ml-auto text-xs tabular-nums text-ink-muted">
              {UI_STRINGS.deskWaitLabel}{' '}
              {formatDurationSeconds(item.wait_seconds)}
            </span>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-ink-muted">
            {item.summary ?? item.reason}
          </p>
        </ListBoxItem>
      ))}
    </ListBox>
  );
}
