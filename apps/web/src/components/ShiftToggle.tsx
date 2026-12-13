import type { Dispatcher, DispatcherShiftState } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

export interface ShiftToggleProps {
  readonly dispatchers: readonly Dispatcher[];
  readonly busy: boolean;
  readonly onToggle: (
    dispatcherId: string,
    state: DispatcherShiftState,
  ) => Promise<void>;
}

function nextState(current: DispatcherShiftState | null): DispatcherShiftState {
  return current === 'ON_SHIFT' ? 'OFF_SHIFT' : 'ON_SHIFT';
}

function toggleLabel(current: DispatcherShiftState | null): string {
  return current === 'ON_SHIFT'
    ? UI_STRINGS.deskShiftGoOff
    : UI_STRINGS.deskShiftGoOn;
}

export function ShiftToggle({ dispatchers, busy, onToggle }: ShiftToggleProps) {
  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.deskShiftTitle}
      </h3>
      {dispatchers.length === 0 ? (
        <p className="mt-2 text-sm text-status-locked">
          {UI_STRINGS.deskNobodyOnShift}
        </p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2">
          {dispatchers.map((dispatcher) => (
            <li
              key={dispatcher.id}
              className="flex items-center gap-2 rounded-lg border border-surface-muted bg-surface-elevated px-2 py-1"
            >
              <span className="text-sm text-ink-primary">
                {dispatcher.display_name}
              </span>
              <span className="rounded bg-surface-muted px-1.5 py-0.5 text-xs text-ink-secondary">
                {dispatcher.shift_state ?? 'OFF_SHIFT'}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void onToggle(dispatcher.id, nextState(dispatcher.shift_state))
                }
                className="rounded border border-surface-muted px-2 py-1 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {toggleLabel(dispatcher.shift_state)}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onToggle(dispatcher.id, 'BREAK')}
                className="rounded border border-surface-muted px-2 py-1 text-xs text-ink-secondary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {UI_STRINGS.deskShiftBreak}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
