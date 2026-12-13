import { ApiKeyForm } from './ApiKeyForm';
import { DeskActiveCallCard } from './DeskActiveCallCard';
import { DeskQueue } from './DeskQueue';
import { DeskThreadPanel } from './DeskThreadPanel';
import { DriverRosterPanel } from './DriverRosterPanel';
import { ShiftToggle } from './ShiftToggle';
import { useDesk } from '../hooks/use-desk';
import { UI_STRINGS } from '../strings';

export function DeskView() {
  const desk = useDesk();
  const onShift = desk.queue?.on_shift ?? [];
  const firstOnShift = onShift[0];
  const selected = desk.selectedItem;
  const reassignTarget =
    onShift.find((entry) => entry.id !== selected?.claimed_by) ?? firstOnShift;
  const activeDispatcherName =
    onShift.find((entry) => entry.active_call_id !== null)?.display_name ?? null;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-ink-primary">
              {UI_STRINGS.deskTitle}
            </h2>
            <p className="text-xs text-ink-secondary">
              {UI_STRINGS.deskSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void desk.refresh()}
            disabled={desk.loading || !desk.apiKeyReady}
            className="rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {desk.loading ? UI_STRINGS.deskRefreshing : UI_STRINGS.deskRefresh}
          </button>
        </div>
        <ApiKeyForm
          apiKeyDraft={desk.apiKeyDraft}
          apiKeyReady={desk.apiKeyReady}
          onDraftChange={desk.onApiKeyDraftChange}
          onSubmit={desk.onApiKeySubmit}
        />
      </header>

      {desk.error !== null ? (
        <p
          role="status"
          aria-live="assertive"
          className="rounded-lg border border-status-danger/40 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        >
          {desk.error}
        </p>
      ) : null}

      {desk.apiKeyReady && desk.queue === null && !desk.loading ? (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg border border-status-locked/40 bg-status-locked/10 px-3 py-2 text-xs text-status-locked"
        >
          {UI_STRINGS.deskOutage}
        </p>
      ) : null}

      <section className="rounded-xl border border-surface-muted bg-surface-panel p-3">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
          {UI_STRINGS.deskOnShiftTitle}
        </h3>
        {onShift.length === 0 ? (
          <p className="mt-1 text-sm text-status-locked">
            {UI_STRINGS.deskNobodyOnShift}
          </p>
        ) : (
          <ul className="mt-1 flex flex-wrap gap-2">
            {onShift.map((dispatcher) => (
              <li
                key={dispatcher.id}
                className="rounded bg-status-active/20 px-2 py-1 text-xs font-semibold text-status-active"
              >
                {dispatcher.display_name}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-7">
          <DeskQueue
            items={desk.queue?.items ?? []}
            selectedId={desk.selectedItemId}
            onSelect={desk.selectItem}
          />
          <DeskActiveCallCard
            item={selected}
            dispatcherName={activeDispatcherName}
            busy={desk.busy}
            error={desk.error}
            onTakeOver={() => {
              if (selected !== null && firstOnShift !== undefined) {
                void desk.takeItem(selected.id, firstOnShift.id);
              }
            }}
            onReassign={() => {
              if (selected !== null && reassignTarget !== undefined) {
                void desk.reassignItem(selected.id, reassignTarget.id);
              }
            }}
            onCallback={() => {
              if (selected !== null) {
                void desk.callbackItem(selected.id);
              }
            }}
          />
          <DeskThreadPanel
            itemId={desk.selectedItemId}
            messages={desk.thread}
            onReply={desk.reply}
            replying={desk.busy}
            error={null}
          />
        </div>
        <div className="flex flex-col gap-4 lg:col-span-5">
          <ShiftToggle
            dispatchers={desk.dispatchers}
            busy={desk.busy}
            onToggle={desk.toggleShift}
          />
          <DriverRosterPanel
            drivers={desk.drivers}
            busy={desk.busy}
            error={null}
            onAdd={desk.addDriver}
            onRemove={desk.removeDriver}
          />
        </div>
      </div>
    </div>
  );
}
