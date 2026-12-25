import { useState, type FormEvent } from 'react';
import type { DeskMessage, EscalationQueueItem } from '@swarm-voice/contracts';
import { UI_STRINGS } from '../strings';

interface DeskThreadPanelProps {
  readonly item: EscalationQueueItem | null;
  readonly messages: readonly DeskMessage[];
  readonly canJoin: boolean;
  readonly canLeave: boolean;
  readonly joined: boolean;
  readonly busy: boolean;
  readonly onJoin: () => void;
  readonly onLeave: () => void;
  readonly onPostNote: (body: string) => Promise<void>;
}

export function DeskThreadPanel({
  item,
  messages,
  canJoin,
  canLeave,
  joined,
  busy,
  onJoin,
  onLeave,
  onPostNote,
}: DeskThreadPanelProps) {
  const [draft, setDraft] = useState('');

  if (!item) {
    return <p className="text-sm text-slate-400">Select a queue item.</p>;
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    await onPostNote(body);
    setDraft('');
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-slate-100">{item.driver_name ?? item.call_id}</div>
          <div className="text-xs text-slate-400">{item.reason}</div>
        </div>
        <div className="flex gap-2">
          {canJoin && (
            <button type="button" disabled={busy} onClick={onJoin} className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
              {busy ? UI_STRINGS.deskJoining : UI_STRINGS.deskJoin}
            </button>
          )}
          {canLeave && (
            <button type="button" disabled={busy} onClick={onLeave} className="rounded bg-slate-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
              {busy ? UI_STRINGS.deskLeaving : UI_STRINGS.deskLeave}
            </button>
          )}
        </div>
      </div>
      {joined && <p className="text-xs text-emerald-300">{UI_STRINGS.deskJoined}</p>}

      <ul className="space-y-2 max-h-72 overflow-auto">
        {messages.map((msg) => (
          <li key={msg.id} className="rounded border border-slate-700 bg-slate-900/40 p-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>{msg.author}</span>
              <span>{new Date(msg.created_at).toLocaleTimeString()}</span>
            </div>
            <p className="mt-1 text-sm text-slate-200 whitespace-pre-wrap">{msg.body}</p>
          </li>
        ))}
      </ul>

      <form onSubmit={(e) => { void submit(e); }} className="space-y-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={UI_STRINGS.deskNotePlaceholder}
          className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-slate-100"
          rows={3}
        />
        <button type="submit" disabled={busy || draft.trim().length === 0} className="rounded bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
          {UI_STRINGS.deskPostNote}
        </button>
      </form>
    </div>
  );
}
