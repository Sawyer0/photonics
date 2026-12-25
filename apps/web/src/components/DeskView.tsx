import { UI_STRINGS } from '../strings';
import { useDesk } from '../hooks/use-desk';
import { DeskQueue } from './DeskQueue';
import { DeskThreadPanel } from './DeskThreadPanel';
import { DriverRosterPanel } from './DriverRosterPanel';

export function DeskView() {
  const desk = useDesk();

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-100">{UI_STRINGS.deskTitle}</h2>
        <p className="text-sm text-slate-400">{UI_STRINGS.deskSubtitle}</p>
      </div>

      {desk.wakingUp ? (
        <p className="rounded border border-sky-500/40 bg-sky-500/10 p-2 text-sm text-sky-200">{UI_STRINGS.deskWakingUp}</p>
      ) : desk.error ? (
        <p className="rounded border border-red-500/40 bg-red-500/10 p-2 text-sm text-red-200">{desk.error}</p>
      ) : null}

      <section className="rounded border border-slate-800 bg-slate-900/40 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">{UI_STRINGS.deskRoundTitle}</h3>
            <p className="text-xs text-slate-400">
              {desk.activeRound ? `${UI_STRINGS.deskRoundActive} (${desk.activeRound.targets.length} drivers)` : UI_STRINGS.deskRoundNone}
            </p>
          </div>
          <button
            type="button"
            onClick={() => { void desk.startRound(); }}
            disabled={desk.busy}
            className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {desk.busy ? UI_STRINGS.deskRoundStarting : UI_STRINGS.deskRoundStart}
          </button>
        </div>
        {desk.activeRound && (
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {desk.activeRound.targets.map((t) => (
              <li key={t.driver_id} className="rounded border border-slate-700 p-2 text-xs text-slate-300">
                <div className="font-medium text-slate-100">{t.driver_name}</div>
                <div>{t.call_status}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border border-slate-800 bg-slate-900/40 p-4">
        <h3 className="text-sm font-semibold text-slate-100">{UI_STRINGS.deskOnShiftTitle}</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {desk.dispatchers.map((d) => (
            <button
              key={d.id}
              type="button"
              disabled={desk.busy}
              onClick={() => { void desk.toggleShift(d.id, d.shift_state === 'ON_SHIFT' ? 'OFF_SHIFT' : 'ON_SHIFT'); }}
              className={`rounded px-3 py-1.5 text-xs font-semibold ${d.shift_state === 'ON_SHIFT' ? 'bg-emerald-600 text-white' : 'bg-slate-700 text-slate-200'}`}
            >
              {d.display_name} ({d.shift_state ?? 'OFF'})
            </button>
          ))}
        </div>
        {!desk.onShiftDispatcher && <p className="mt-2 text-xs text-amber-300">{UI_STRINGS.deskNoDispatcher}</p>}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded border border-slate-800 bg-slate-900/40 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">{UI_STRINGS.deskSectionTitle}</h3>
            {desk.loading && <span className="text-xs text-slate-400">Loading...</span>}
          </div>
          <DeskQueue items={desk.queue?.items ?? []} selectedItemId={desk.selectedItemId} onSelect={desk.selectItem} />
        </section>

        <section className="rounded border border-slate-800 bg-slate-900/40 p-4">
          <DeskThreadPanel
            item={desk.selectedItem}
            messages={desk.thread}
            canJoin={desk.canJoinSelected}
            canLeave={desk.canLeaveSelected}
            joined={desk.joinedItemId === desk.selectedItem?.id}
            busy={desk.busy || desk.joinBusy}
            onJoin={() => { void desk.joinSelected(); }}
            onLeave={() => { void desk.leaveSelected(); }}
            onPostNote={desk.reply}
          />
        </section>
      </div>

      <DriverRosterPanel
        drivers={desk.drivers}
        busy={desk.busy}
        error={null}
        onAdd={desk.addDriver}
        onRemove={desk.removeDriver}
      />
    </div>
  );
}
