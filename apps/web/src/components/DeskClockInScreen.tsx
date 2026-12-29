import { useId, useState, type FormEvent } from 'react';
import { Radio } from 'lucide-react';
import { UI_STRINGS } from '../strings';

export interface DeskClockInScreenProps {
  readonly busy: boolean;
  readonly wakingUp: boolean;
  readonly error: string | null;
  readonly onClockIn: (displayName: string) => Promise<boolean>;
}

export function DeskClockInScreen({
  busy,
  wakingUp,
  error,
  onClockIn,
}: DeskClockInScreenProps) {
  const [name, setName] = useState('');
  const inputId = useId();

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length === 0) return;
    void onClockIn(trimmed);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-6 text-ink">
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-xs flex-col items-center gap-6"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-sm bg-accent-quiet text-accent">
            <Radio aria-hidden="true" size={18} strokeWidth={1.75} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {UI_STRINGS.deskTitle}
          </h1>
        </div>

        <div className="flex w-full flex-col gap-3">
          <label htmlFor={inputId} className="sr-only">
            {UI_STRINGS.deskEmployeeNameLabel}
          </label>
          <input
            id={inputId}
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={UI_STRINGS.deskEmployeeNamePlaceholder}
            autoFocus
            className="desk-input h-11 w-full rounded-sm border border-line bg-panel px-3.5 text-sm text-ink placeholder:text-ink-muted"
          />
          <button
            type="submit"
            disabled={busy || name.trim().length === 0}
            className="desk-btn inline-flex h-11 w-full items-center justify-center rounded-sm bg-accent text-sm font-medium text-on-accent hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-50"
          >
            {UI_STRINGS.deskClockIn}
          </button>
        </div>

        {wakingUp ? (
          <p role="status" aria-live="polite" className="text-xs text-accent">
            {UI_STRINGS.deskWakingUp}
          </p>
        ) : error !== null ? (
          <p role="status" aria-live="assertive" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}
