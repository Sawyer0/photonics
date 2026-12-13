import type { Dispatcher, DispatcherShiftState } from '@swarm-voice/contracts';
import { Button, ToggleButton } from 'react-aria-components';
import { Coffee } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface ShiftToggleProps {
  readonly dispatchers: readonly Dispatcher[];
  readonly busy: boolean;
  readonly onToggle: (
    dispatcherId: string,
    state: DispatcherShiftState,
  ) => Promise<void>;
}

export function ShiftToggle({ dispatchers, busy, onToggle }: ShiftToggleProps) {
  return (
    <section className="rounded-md border border-line bg-panel p-4">
      <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
        {UI_STRINGS.deskShiftTitle}
      </h3>
      {dispatchers.length === 0 ? (
        <p className="mt-2 text-sm text-warning">
          {UI_STRINGS.deskNobodyOnShift}
        </p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2">
          {dispatchers.map((dispatcher) => {
            const onShift = dispatcher.shift_state === 'ON_SHIFT';
            return (
              <li
                key={dispatcher.id}
                className="flex items-center gap-2 rounded-sm border border-line bg-raised px-2 py-1"
              >
                <span className="text-sm text-ink">
                  {dispatcher.display_name}
                </span>
                <span className="rounded-xs bg-panel px-1.5 py-0.5 text-2xs uppercase tracking-[0.05em] text-ink-muted">
                  {dispatcher.shift_state ?? 'OFF_SHIFT'}
                </span>
                <ToggleButton
                  isSelected={onShift}
                  isDisabled={busy}
                  onChange={(selected) =>
                    void onToggle(
                      dispatcher.id,
                      selected ? 'ON_SHIFT' : 'OFF_SHIFT',
                    )
                  }
                  className="rounded-sm border border-line px-2 py-1 text-xs font-semibold text-ink outline-none hover:bg-panel data-[selected]:border-accent data-[selected]:bg-accent-quiet data-[selected]:text-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
                >
                  {onShift
                    ? UI_STRINGS.deskShiftGoOff
                    : UI_STRINGS.deskShiftGoOn}
                </ToggleButton>
                <Button
                  isDisabled={busy}
                  onPress={() => void onToggle(dispatcher.id, 'BREAK')}
                  className="inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 text-xs text-ink-muted outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-accent data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
                >
                  <Coffee aria-hidden="true" size={12} strokeWidth={1.5} />
                  {UI_STRINGS.deskShiftBreak}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
