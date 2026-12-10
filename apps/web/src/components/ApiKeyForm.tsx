import type { FormEvent } from 'react';
import { UI_STRINGS } from '../strings';

export interface ApiKeyFormProps {
  readonly apiKeyDraft: string;
  readonly apiKeyReady: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function ApiKeyForm({
  apiKeyDraft,
  apiKeyReady,
  onDraftChange,
  onSubmit,
}: ApiKeyFormProps) {
  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={onSubmit} className="flex items-end gap-2">
        <div>
          <label
            htmlFor="swarm-api-key"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            {UI_STRINGS.apiKeyLabel}
          </label>
          <input
            id="swarm-api-key"
            type="password"
            value={apiKeyDraft}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder={UI_STRINGS.apiKeyPlaceholder}
            className="w-56 rounded-lg border border-surface-muted bg-surface-canvas px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg border border-surface-muted bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
        >
          {UI_STRINGS.apiKeySave}
        </button>
        {apiKeyReady ? (
          <span className="rounded bg-status-active/20 px-2 py-1 text-xs font-semibold text-status-active">
            {UI_STRINGS.apiKeySavedBadge}
          </span>
        ) : null}
      </form>
      {!apiKeyReady ? (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg border border-status-locked/40 bg-status-locked/10 px-3 py-2 text-xs text-status-locked"
        >
          {UI_STRINGS.apiKeyMissingWarning}
        </p>
      ) : null}
    </div>
  );
}
