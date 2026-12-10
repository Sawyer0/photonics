import { useState, type FormEvent } from 'react';
import type { LoadStatus } from '@swarm-voice/contracts';
import type { HitlPrompt } from '../hooks/use-swarm-stream';
import { loadStatusBadgeClass } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface HitlInboxProps {
  readonly prompts: readonly HitlPrompt[];
  readonly onSubmitFacts: (facts: Record<string, unknown>) => Promise<void>;
  readonly loadStatusByCall?: Readonly<Record<string, LoadStatus>>;
}

export function HitlInbox({
  prompts,
  onSubmitFacts,
  loadStatusByCall = {},
}: HitlInboxProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [submittingHash, setSubmittingHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFieldChange = (key: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = (
    event: FormEvent<HTMLFormElement>,
    prompt: HitlPrompt,
  ) => {
    event.preventDefault();
    const facts: Record<string, unknown> = {};
    for (const key of prompt.missingFactKeys) {
      const value = (drafts[key] ?? '').trim();
      if (value.length > 0) {
        facts[key] = value;
      }
    }
    if (Object.keys(facts).length === 0) {
      setError(UI_STRINGS.hitlEmptySubmitError);
      return;
    }

    setError(null);
    setSubmittingHash(prompt.factKeyHash);
    void onSubmitFacts(facts)
      .then(() => {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const key of Object.keys(facts)) {
            delete next[key];
          }
          return next;
        });
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : UI_STRINGS.hitlSubmitFailedError);
      })
      .finally(() => {
        setSubmittingHash(null);
      });
  };

  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.hitlSectionTitle}
      </h2>

      {prompts.length > 0 ? (
        <p
          role="status"
          aria-live="assertive"
          className="mb-3 rounded-lg bg-status-hold/20 px-3 py-2 text-xs font-semibold text-status-hold"
        >
          {UI_STRINGS.hitlUrgentBanner}
        </p>
      ) : null}

      {error !== null ? (
        <p
          role="status"
          aria-live="assertive"
          className="mb-3 text-xs text-status-danger"
        >
          {error}
        </p>
      ) : null}

      {prompts.length === 0 ? (
        <p className="text-xs text-ink-muted">{UI_STRINGS.noHitlPrompts}</p>
      ) : (
        <div className="space-y-3">
          {prompts.map((prompt) => {
            const isSubmitting = submittingHash === prompt.factKeyHash;
            const loadStatus = loadStatusByCall[prompt.targetCallId];
            return (
              <form
                key={prompt.factKeyHash}
                onSubmit={(e) => handleSubmit(e, prompt)}
                className="space-y-2 rounded-lg border border-surface-muted bg-surface-elevated p-3"
              >
                <p className="flex items-center justify-between gap-2 font-mono text-xs text-ink-secondary">
                  <span>{prompt.targetCallId}</span>
                  {loadStatus !== undefined ? (
                    <span
                      className={`rounded px-2 py-0.5 font-sans font-semibold ${
                        loadStatusBadgeClass(loadStatus)
                      }`}
                    >
                      {loadStatus}
                    </span>
                  ) : null}
                </p>
                {prompt.missingFactKeys.map((factKey) => {
                  const inputId = `hitl-${prompt.factKeyHash}-${factKey}`;
                  return (
                    <div key={factKey}>
                      <label
                        htmlFor={inputId}
                        className="mb-1 block font-mono text-xs font-medium text-ink-primary"
                      >
                        {factKey}
                      </label>
                      <input
                        id={inputId}
                        type="text"
                        value={drafts[factKey] ?? ''}
                        onChange={(e) => handleFieldChange(factKey, e.target.value)}
                        placeholder={UI_STRINGS.hitlAnswerPlaceholder}
                        className="w-full rounded-lg border border-surface-muted bg-surface-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
                      />
                    </div>
                  );
                })}
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent-primary"
                >
                  {isSubmitting ? UI_STRINGS.hitlSubmitting : UI_STRINGS.hitlSubmit}
                </button>
              </form>
            );
          })}
        </div>
      )}
    </section>
  );
}
