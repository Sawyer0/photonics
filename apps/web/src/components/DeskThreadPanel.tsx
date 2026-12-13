import { useState, type FormEvent } from 'react';
import type { DeskMessage } from '@swarm-voice/contracts';
import { Button, Label, TextArea, TextField } from 'react-aria-components';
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
    <section className="rounded-md border border-line bg-panel p-4">
      <h3 className="text-2xs font-semibold uppercase tracking-[0.05em] text-ink-muted">
        {UI_STRINGS.deskThreadTitle}
      </h3>
      {itemId === null ? (
        <p className="mt-2 text-sm text-ink-muted">
          {UI_STRINGS.deskSelectItem}
        </p>
      ) : (
        <>
          <ol className="mt-3 flex max-h-64 flex-col gap-2 overflow-y-auto overscroll-contain">
            {messages.length === 0 ? (
              <li className="text-sm text-ink-muted">
                {UI_STRINGS.deskThreadEmpty}
              </li>
            ) : (
              messages.map((message) => (
                <li
                  key={message.id}
                  className="rounded-sm border border-line bg-raised p-2"
                >
                  <div className="flex items-center gap-2 text-2xs uppercase tracking-[0.05em] text-ink-muted">
                    <span className="font-semibold">
                      {message.author === 'AGENT'
                        ? UI_STRINGS.deskThreadAgent
                        : UI_STRINGS.deskThreadDispatcher}
                    </span>
                    <span className="tabular-nums">
                      {formatTimeShort(message.created_at)}
                    </span>
                    {message.relay_outcome !== null ? (
                      <span className="rounded-xs border border-accent/30 bg-accent-quiet px-1.5 py-0.5 font-semibold text-accent">
                        {UI_STRINGS.deskThreadRelayPrefix} {message.relay_outcome}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-ink">
                    {message.body}
                  </p>
                </li>
              ))
            )}
          </ol>
          <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-2">
            <TextField
              value={draft}
              onChange={setDraft}
              isDisabled={replying}
              className="flex flex-col gap-1"
            >
              <Label className="sr-only">{UI_STRINGS.deskThreadTitle}</Label>
              <TextArea
                rows={2}
                placeholder={UI_STRINGS.deskThreadPlaceholder}
                className="rounded-sm border border-control bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </TextField>
            <Button
              type="submit"
              isDisabled={replying || draft.trim().length === 0}
              className="self-start rounded-sm bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent outline-none transition-colors duration-[120ms] hover:bg-accent-strong focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
            >
              {replying
                ? UI_STRINGS.deskThreadSending
                : UI_STRINGS.deskThreadReply}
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
        </>
      )}
    </section>
  );
}
