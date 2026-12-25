import type { EscalationQueueItem } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

interface DeskQueueProps {
  readonly items: readonly EscalationQueueItem[];
  readonly selectedItemId: string | null;
  readonly onSelect: (itemId: string) => void;
}

function severityClass(severity: EscalationQueueItem['severity']): string {
  return severity === 'RED' ? 'border-red-500/60 bg-red-500/10' : 'border-amber-500/60 bg-amber-500/10';
}

export function DeskQueue({ items, selectedItemId, onSelect }: DeskQueueProps) {
  if (items.length === 0) {
    return <p className="text-sm text-slate-400">{UI_STRINGS.deskEmptyQueue}</p>;
  }
  return (
    <ul className="space-y-2">
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onSelect(item.id)}
            className={`w-full rounded border p-3 text-left ${severityClass(item.severity)} ${selectedItemId === item.id ? 'ring-1 ring-sky-400' : ''}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-200">{item.severity}</span>
              <span className="text-xs text-slate-400">{item.state}</span>
            </div>
            <div className="mt-1 text-sm text-slate-100">{item.driver_name ?? item.load_id ?? item.call_id}</div>
            <div className="mt-1 text-xs text-slate-300">{item.reason}</div>
            <div className="mt-2 text-xs text-slate-400">{UI_STRINGS.deskWaitLabel}: {item.wait_seconds}s</div>
          </button>
        </li>
      ))}
    </ul>
  );
}
