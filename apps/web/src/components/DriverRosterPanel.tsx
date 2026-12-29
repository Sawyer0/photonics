import { useState, type FormEvent } from 'react';
import type { Driver } from '@swarm-voice/contracts';
import { Button, Input, Label, TextField } from 'react-aria-components';
import { Trash2, UserPlus } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export type DriverEndpointType = 'phone' | 'browser';

export interface DriverDraft {
  readonly phone: string;
  readonly displayName: string;
  readonly loadId: string;
}

export interface DriverRosterPanelProps {
  readonly drivers: readonly Driver[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAdd: (draft: DriverDraft) => Promise<boolean>;
  readonly onRemove: (driverId: string) => Promise<void>;
}

const INPUT_CLASS =
  'desk-input h-9 w-full rounded-sm border border-line bg-canvas px-3 text-sm text-ink placeholder:text-ink-muted';

function nextBrowserLineId(drivers: readonly Driver[]): string {
  const used = new Set(
    drivers.map((d) => d.phone_e164).filter((v) => v.startsWith('client:browser-line-')),
  );
  for (let i = 1; i <= 99; i += 1) {
    const candidate = `client:browser-line-${i}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return 'client:browser-line-1';
}

export function DriverRosterPanel({
  drivers,
  busy,
  error,
  onAdd,
  onRemove,
}: DriverRosterPanelProps) {
  const [endpointType, setEndpointType] = useState<DriverEndpointType>('phone');
  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loadId, setLoadId] = useState('');

  const handleEndpointTypeChange = (nextType: DriverEndpointType) => {
    setEndpointType(nextType);
    if (nextType === 'browser') {
      setPhone(nextBrowserLineId(drivers));
    } else if (phone.startsWith('client:')) {
      setPhone('');
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phone.trim().length === 0 || displayName.trim().length === 0) {
      return;
    }
    void onAdd({ phone, displayName, loadId }).then((ok) => {
      if (!ok) return;
      setPhone(endpointType === 'browser' ? nextBrowserLineId(drivers) : '');
      setDisplayName('');
      setLoadId('');
    });
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="shrink-0">
        <h2 className="text-base font-semibold tracking-tight text-ink">
          {UI_STRINGS.deskRosterTitle}
        </h2>
        <p className="mt-0.5 text-xs text-ink-muted">
          {UI_STRINGS.deskRosterSubtitle}
        </p>
      </div>

      <div className="grid min-h-0 flex-1 gap-5 lg:grid-cols-[1fr_280px] lg:items-start">
        <ul className="no-scrollbar max-h-full divide-y divide-line overflow-y-auto rounded-lg border border-line bg-panel">
          {drivers.length === 0 ? (
            <li className="px-4 py-6 text-center text-xs text-ink-muted">
              {UI_STRINGS.deskRosterEmpty}
            </li>
          ) : (
            drivers.map((driver) => {
              const isBrowserLine = driver.phone_e164.startsWith('client:');
              return (
                <li
                  key={driver.id}
                  className="flex min-h-[var(--desk-row-min-h)] items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium text-ink">
                        {driver.display_name}
                      </p>
                      {isBrowserLine ? (
                        <span className="shrink-0 rounded-full bg-accent-quiet px-2 py-0.5 text-[11px] font-medium text-accent">
                          {UI_STRINGS.deskRosterBrowserLineBadge}
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-xs tabular-nums text-ink-muted">
                      {driver.phone_e164}
                      {driver.load_id !== null ? ` · ${driver.load_id}` : ''}
                    </p>
                  </div>
                  <Button
                    aria-label={UI_STRINGS.deskRosterRemoveLabel(driver.display_name)}
                    isDisabled={busy}
                    onPress={() => void onRemove(driver.id)}
                    className="desk-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-ink-muted outline-none hover:bg-danger-soft hover:text-danger focus-visible:ring-2 focus-visible:ring-accent data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
                  >
                    <Trash2 aria-hidden="true" size={15} strokeWidth={1.75} />
                  </Button>
                </li>
              );
            })
          )}
        </ul>

        <form
          onSubmit={handleSubmit}
          className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-4"
        >
          <div
            role="tablist"
            aria-label={UI_STRINGS.deskRosterEndpointTypeLabel}
            className="grid grid-cols-2 gap-1 rounded-sm bg-canvas p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={endpointType === 'phone'}
              onClick={() => handleEndpointTypeChange('phone')}
              className={
                endpointType === 'phone'
                  ? 'desk-btn desk-seg-active rounded-sm px-2 py-1 text-xs font-medium'
                  : 'desk-btn rounded-sm px-2 py-1 text-xs font-medium text-ink-muted hover:text-ink'
              }
            >
              {UI_STRINGS.deskRosterPhone}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={endpointType === 'browser'}
              onClick={() => handleEndpointTypeChange('browser')}
              className={
                endpointType === 'browser'
                  ? 'desk-btn desk-seg-active rounded-sm px-2 py-1 text-xs font-medium'
                  : 'desk-btn rounded-sm px-2 py-1 text-xs font-medium text-ink-muted hover:text-ink'
              }
            >
              {UI_STRINGS.deskRosterBrowserLine}
            </button>
          </div>

          <TextField
            value={displayName}
            onChange={setDisplayName}
            className="flex flex-col gap-1.5"
          >
            <Label className="text-xs font-medium text-ink-2">
              {UI_STRINGS.deskRosterName}
            </Label>
            <Input
              placeholder={UI_STRINGS.deskRosterNamePlaceholder}
              className={INPUT_CLASS}
            />
          </TextField>

          <TextField
            value={phone}
            onChange={setPhone}
            className="flex flex-col gap-1.5"
          >
            <Label className="text-xs font-medium text-ink-2">
              {endpointType === 'browser'
                ? UI_STRINGS.deskRosterBrowserLineLabel
                : UI_STRINGS.deskRosterPhone}
            </Label>
            <Input
              placeholder={
                endpointType === 'browser'
                  ? UI_STRINGS.deskRosterBrowserLinePlaceholder
                  : UI_STRINGS.deskRosterPhonePlaceholder
              }
              className={INPUT_CLASS}
            />
          </TextField>

          <TextField
            value={loadId}
            onChange={setLoadId}
            className="flex flex-col gap-1.5"
          >
            <Label className="text-xs font-medium text-ink-2">
              {UI_STRINGS.deskRosterLoad}
            </Label>
            <Input
              placeholder={UI_STRINGS.deskRosterLoadPlaceholder}
              className={INPUT_CLASS}
            />
          </TextField>

          <Button
            type="submit"
            isDisabled={busy}
            className="desk-btn mt-1 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-sm bg-accent px-4 text-xs font-medium text-on-accent outline-none hover:bg-accent-strong focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
          >
            <UserPlus aria-hidden="true" size={14} strokeWidth={1.75} />
            <span>{UI_STRINGS.deskRosterAdd}</span>
          </Button>

          {error !== null ? (
            <p
              role="status"
              aria-live="assertive"
              className="text-xs text-danger"
            >
              {error}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  );
}
