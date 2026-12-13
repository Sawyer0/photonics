import { useState, type FormEvent } from 'react';
import type { Driver } from '@swarm-voice/contracts';
import { Button, Input, Label, TextField } from 'react-aria-components';
import { Trash2, UserPlus } from 'lucide-react';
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

const FIELD_CLASS =
  'rounded-sm border border-control bg-canvas px-2 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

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
    <section className="rounded-md border border-line bg-panel p-4">
      <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
        {UI_STRINGS.deskRosterTitle}
      </h3>
      <ul className="mt-3 flex flex-col gap-2">
        {drivers.length === 0 ? (
          <li className="text-sm text-ink-muted">
            {UI_STRINGS.deskRosterEmpty}
          </li>
        ) : (
          drivers.map((driver) => (
            <li
              key={driver.id}
              className="flex min-h-[var(--desk-row-min-h)] items-center gap-2 rounded-sm border border-line bg-raised px-[var(--desk-row-px)] py-[var(--desk-row-py)]"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">
                  {driver.display_name}
                </p>
                <p className="truncate text-xs tabular-nums text-ink-muted">
                  {driver.phone_e164}
                  {driver.load_id !== null ? ` · ${driver.load_id}` : ''}
                </p>
              </div>
              <Button
                aria-label={`${UI_STRINGS.deskRosterRemove} ${driver.display_name}`}
                isDisabled={busy}
                onPress={() => void onRemove(driver.id)}
                className="ml-auto inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 text-xs text-danger outline-none hover:bg-panel focus-visible:ring-2 focus-visible:ring-accent data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
              >
                <Trash2 aria-hidden="true" size={12} strokeWidth={1.5} />
                {UI_STRINGS.deskRosterRemove}
              </Button>
            </li>
          ))
        )}
      </ul>
      <form onSubmit={handleSubmit} className="mt-3 grid gap-2 sm:grid-cols-3">
        <TextField
          value={phone}
          onChange={setPhone}
          className="flex flex-col gap-1"
        >
          <Label className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.deskRosterPhone}
          </Label>
          <Input placeholder="+15550002001" className={FIELD_CLASS} />
        </TextField>
        <TextField
          value={displayName}
          onChange={setDisplayName}
          className="flex flex-col gap-1"
        >
          <Label className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.deskRosterName}
          </Label>
          <Input className={FIELD_CLASS} />
        </TextField>
        <TextField value={loadId} onChange={setLoadId} className="flex flex-col gap-1">
          <Label className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
            {UI_STRINGS.deskRosterLoad}
          </Label>
          <Input className={FIELD_CLASS} />
        </TextField>
        <Button
          type="submit"
          isDisabled={busy}
          className="inline-flex items-center justify-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent outline-none hover:bg-accent-strong focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 sm:col-span-3"
        >
          <UserPlus aria-hidden="true" size={14} strokeWidth={1.5} />
          {UI_STRINGS.deskRosterAdd}
        </Button>
      </form>
      {error !== null ? (
        <p
          role="status"
          aria-live="assertive"
          className="mt-2 text-xs text-danger"
        >
          {error}
        </p>
      ) : null}
    </section>
  );
}
