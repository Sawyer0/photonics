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
    <div data-presenter={presenter.presenter ? 'true' : 'false'} className="flex flex-col gap-4">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold text-ink">{UI_STRINGS.deskTitle}</h2>
            <p className="text-xs text-ink-muted">{UI_STRINGS.deskSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
          className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {desk.error}
        </p>
      ) : null}

      {desk.apiKeyReady && desk.queue === null && !desk.loading ? (
        <p
          role="status"
          aria-live="polite"
          className="rounded-sm border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
        >
          {UI_STRINGS.deskOutage}
        </p>
      ) : null}

      <DeskLiveCall
        item={selected}
        messages={desk.thread}
        fields={fields}
        warmTransfer={warmTransfer}
      />

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-7">
          <section className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
                {UI_STRINGS.deskSectionTitle}
              </h3>
              <ul className="flex flex-wrap gap-1.5" aria-label={UI_STRINGS.deskOnShiftTitle}>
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
            <DeskQueue
              items={desk.queue?.items ?? []}
              selectedId={desk.selectedItemId}
              onSelect={desk.selectItem}
            />
          </section>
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
