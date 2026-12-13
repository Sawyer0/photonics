import { ApiKeyForm } from './ApiKeyForm';
import { DeskActiveCallCard } from './DeskActiveCallCard';
import { DeskLiveCall, EMPTY_LIVE_FIELDS, type LiveExtractedFields } from './DeskLiveCall';
import { DeskQueue } from './DeskQueue';
import { DeskThreadPanel } from './DeskThreadPanel';
import { DriverRosterPanel } from './DriverRosterPanel';
import { PresenterModeToggle } from './PresenterModeToggle';
import { ShiftToggle } from './ShiftToggle';
import { useDesk } from '../hooks/use-desk';
import { usePresenterMode } from '../hooks/use-presenter-mode';
import { UI_STRINGS } from '../strings';

export function DeskView() {
  const desk = useDesk();
  const presenter = usePresenterMode();
  const onShift = desk.queue?.on_shift ?? [];
  const firstOnShift = onShift[0];
  const selected = desk.selectedItem;
  const reassignTarget =
    onShift.find((entry) => entry.id !== selected?.claimed_by) ?? firstOnShift;
  const activeDispatcherName =
    onShift.find((entry) => entry.active_call_id !== null)?.display_name ?? null;
  const warmTransfer =
    selected !== null && selected.severity === 'RED' && selected.claimed_by !== null;
  const fields: LiveExtractedFields = {
    ...EMPTY_LIVE_FIELDS,
    issue: warmTransfer && selected !== null
      ? (selected.summary ?? selected.reason)
      : null,
  };

  return (
    <div
      data-presenter={presenter.presenter ? 'true' : 'false'}
      className="flex min-h-[calc(100vh-3.25rem)] flex-col"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-ink">{UI_STRINGS.deskTitle}</h2>
          <p className="truncate text-xs text-ink-muted">{UI_STRINGS.deskSubtitle}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <PresenterModeToggle
            enabled={presenter.presenter}
            onChange={presenter.setPresenter}
          />
          <button
            type="button"
            onClick={() => void desk.refresh()}
            disabled={desk.loading || !desk.apiKeyReady}
            className="rounded-sm border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {desk.loading ? UI_STRINGS.deskRefreshing : UI_STRINGS.deskRefresh}
          </button>
        </div>
      </header>

      <div className="border-b border-line bg-panel px-4 py-2">
        <ApiKeyForm
          apiKeyDraft={desk.apiKeyDraft}
          apiKeyReady={desk.apiKeyReady}
          onDraftChange={desk.onApiKeyDraftChange}
          onSubmit={desk.onApiKeySubmit}
        />
      </div>

      {desk.error !== null ? (
        <p
          role="status"
          aria-live="assertive"
          className="border-b border-danger/40 bg-danger/10 px-4 py-2 text-xs text-danger"
        >
          {desk.error}
        </p>
      ) : null}

      {desk.apiKeyReady && desk.queue === null && !desk.loading ? (
        <p
          role="status"
          aria-live="polite"
          className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-warning"
        >
          {UI_STRINGS.deskOutage}
        </p>
      ) : null}

      <div className="flex flex-1 flex-col lg:grid lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)_minmax(300px,360px)]">
        <aside
          aria-label={UI_STRINGS.deskSectionTitle}
          className="flex flex-col border-line lg:overflow-y-auto lg:border-r"
        >
          <section className="border-b border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
                {UI_STRINGS.deskSectionTitle}
              </h3>
              <ul
                className="flex flex-wrap justify-end gap-1"
                aria-label={UI_STRINGS.deskOnShiftTitle}
              >
                {onShift.length === 0 ? (
                  <li className="text-2xs text-warning">
                    {UI_STRINGS.deskNobodyOnShift}
                  </li>
                ) : (
                  onShift.map((dispatcher) => (
                    <li
                      key={dispatcher.id}
                      className="rounded-xs border border-line px-1.5 py-0.5 text-2xs uppercase tracking-[0.05em] text-ink-muted"
                    >
                      {dispatcher.display_name}
                    </li>
                  ))
                )}
              </ul>
            </div>
            <div className="mt-2">
              <DeskQueue
                items={desk.queue?.items ?? []}
                selectedId={desk.selectedItemId}
                onSelect={desk.selectItem}
              />
            </div>
          </section>
          <section className="p-3">
            <ShiftToggle
              dispatchers={desk.dispatchers}
              busy={desk.busy}
              onToggle={desk.toggleShift}
            />
          </section>
        </aside>

        <main className="flex min-w-0 flex-col lg:overflow-y-auto">
          <div className="p-3">
            <DeskLiveCall
              item={selected}
              messages={desk.thread}
              fields={fields}
              warmTransfer={warmTransfer}
            />
          </div>
          <div className="border-t border-line p-3">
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
          </div>
          <div className="flex-1 border-t border-line p-3">
            <DeskThreadPanel
              itemId={desk.selectedItemId}
              messages={desk.thread}
              onReply={desk.reply}
              replying={desk.busy}
              error={null}
            />
          </div>
        </main>

        <aside className="border-line lg:overflow-y-auto lg:border-l">
          <div className="p-3">
            <DriverRosterPanel
              drivers={desk.drivers}
              busy={desk.busy}
              error={null}
              onAdd={desk.addDriver}
              onRemove={desk.removeDriver}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
