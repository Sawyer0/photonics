import { useState, type FormEvent } from 'react';
import type { Driver } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

export interface DriverDraft {
  readonly phone: string;
  readonly displayName: string;
  readonly loadId: string;
}

export interface DriverRosterPanelProps {
  readonly drivers: readonly Driver[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAdd: (draft: DriverDraft) => Promise<void>;
  readonly onRemove: (driverId: string) => Promise<void>;
}

export function DriverRosterPanel({
  drivers,
  busy,
  error,
  onAdd,
  onRemove,
}: DriverRosterPanelProps) {
  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loadId, setLoadId] = useState('');

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phone.trim().length === 0 || displayName.trim().length === 0) {
      return;
    }
    void onAdd({ phone, displayName, loadId }).then(() => {
      setPhone('');
      setDisplayName('');
      setLoadId('');
    });
  };

  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.deskRosterTitle}
      </h3>
      <ul className="mt-3 flex flex-col gap-2">
        {drivers.length === 0 ? (
          <li className="text-sm text-ink-muted">{UI_STRINGS.deskRosterEmpty}</li>
        ) : (
          drivers.map((driver) => (
            <li
              key={driver.id}
              className="flex items-center gap-2 rounded-lg border border-surface-muted bg-surface-elevated p-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink-primary">
                  {driver.display_name}
                </p>
                <p className="truncate text-xs text-ink-secondary">
                  {driver.phone_e164}
                  {driver.load_id !== null ? ` · ${driver.load_id}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void onRemove(driver.id)}
                disabled={busy}
                className="ml-auto rounded border border-surface-muted px-2 py-1 text-xs text-status-danger hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {UI_STRINGS.deskRosterRemove}
              </button>
            </li>
          ))
        )}
      </ul>
      <form onSubmit={handleSubmit} className="mt-3 grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs text-ink-secondary">
          {UI_STRINGS.deskRosterPhone}
          <input
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="+15550002001"
            className="rounded-lg border border-surface-muted bg-surface-canvas px-2 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-secondary">
          {UI_STRINGS.deskRosterName}
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            className="rounded-lg border border-surface-muted bg-surface-canvas px-2 py-1.5 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-secondary">
          {UI_STRINGS.deskRosterLoad}
          <input
            value={loadId}
            onChange={(event) => setLoadId(event.target.value)}
            className="rounded-lg border border-surface-muted bg-surface-canvas px-2 py-1.5 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-3"
        >
          {UI_STRINGS.deskRosterAdd}
        </button>
      </form>
      {error !== null ? (
        <p role="status" aria-live="assertive" className="mt-2 text-xs text-status-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
