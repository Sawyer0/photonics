import { useState, type FormEvent } from 'react';
import type { DeskMessage } from '@swarm-voice/contracts';
import { formatTimeShort } from '../lib/formatters';
import { UI_STRINGS } from '../strings';

export interface DeskThreadPanelProps {
  readonly itemId: string | null;
  readonly messages: readonly DeskMessage[];
  readonly onReply: (body: string) => Promise<void>;
  readonly replying: boolean;
  readonly error: string | null;
}

export function DeskThreadPanel({
  itemId,
  messages,
  onReply,
  replying,
  error,
}: DeskThreadPanelProps) {
  const [draft, setDraft] = useState('');

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = draft.trim();
    if (body.length === 0) {
      return;
    }
    void onReply(body).then(() => setDraft(''));
  };

  return (
    <section className="rounded-xl border border-surface-muted bg-surface-panel p-4">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-secondary">
        {UI_STRINGS.deskThreadTitle}
      </h3>
      {itemId === null ? (
        <p className="mt-2 text-sm text-ink-muted">{UI_STRINGS.deskSelectItem}</p>
      ) : (
        <>
          <ol className="mt-3 flex max-h-64 flex-col gap-2 overflow-y-auto">
            {messages.length === 0 ? (
              <li className="text-sm text-ink-muted">
                {UI_STRINGS.deskThreadEmpty}
              </li>
            ) : (
              messages.map((message) => (
                <li
                  key={message.id}
                  className="rounded-lg border border-surface-muted bg-surface-elevated p-2"
                >
                  <div className="flex items-center gap-2 text-xs text-ink-muted">
                    <span className="font-semibold text-ink-secondary">
                      {message.author === 'AGENT'
                        ? UI_STRINGS.deskThreadAgent
                        : UI_STRINGS.deskThreadDispatcher}
                    </span>
                    <span>{formatTimeShort(message.created_at)}</span>
                    {message.relay_outcome !== null ? (
                      <span className="rounded bg-status-active/20 px-1.5 py-0.5 font-semibold text-status-active">
                        {UI_STRINGS.deskThreadRelayPrefix} {message.relay_outcome}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-ink-primary">
                    {message.body}
                  </p>
                </li>
              ))
            )}
          </ol>
          <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-2">
            <label htmlFor="desk-thread-reply" className="sr-only">
              {UI_STRINGS.deskThreadTitle}
            </label>
            <textarea
              id="desk-thread-reply"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={UI_STRINGS.deskThreadPlaceholder}
              rows={2}
              className="rounded-lg border border-surface-muted bg-surface-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-2 focus:ring-accent-primary"
            />
            <button
              type="submit"
              disabled={replying || draft.trim().length === 0}
              className="self-start rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {replying
                ? UI_STRINGS.deskThreadSending
                : UI_STRINGS.deskThreadReply}
            </button>
          </form>
          {error !== null ? (
            <p role="status" aria-live="assertive" className="mt-2 text-xs text-status-danger">
              {error}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
