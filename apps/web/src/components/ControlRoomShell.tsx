import { useState } from 'react';
import { DeskView } from './DeskView';
import { SwarmControlRoom } from './SwarmControlRoom';
import { UI_STRINGS } from '../strings';

type ControlRoomTab = 'SWARM' | 'DESK';

const TAB_CLASSES =
  'rounded-lg border px-3 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-accent-primary';

export function ControlRoomShell() {
  const [tab, setTab] = useState<ControlRoomTab>('SWARM');
  return (
    <div className="min-h-screen bg-surface-canvas text-ink-primary">
      <nav
        aria-label={UI_STRINGS.appTitle}
        className="flex gap-2 border-b border-surface-muted bg-surface-panel px-4 py-2"
      >
        <button
          type="button"
          aria-pressed={tab === 'SWARM'}
          onClick={() => setTab('SWARM')}
          className={`${TAB_CLASSES} ${
            tab === 'SWARM'
              ? 'border-accent-primary bg-accent-soft text-ink-primary'
              : 'border-surface-muted bg-surface-elevated text-ink-secondary'
          }`}
        >
          {UI_STRINGS.tabSwarm}
        </button>
        <button
          type="button"
          aria-pressed={tab === 'DESK'}
          onClick={() => setTab('DESK')}
          className={`${TAB_CLASSES} ${
            tab === 'DESK'
              ? 'border-accent-primary bg-accent-soft text-ink-primary'
              : 'border-surface-muted bg-surface-elevated text-ink-secondary'
          }`}
        >
          {UI_STRINGS.tabDesk}
        </button>
      </nav>
      {tab === 'SWARM' ? (
        <SwarmControlRoom />
      ) : (
        <main className="mx-auto max-w-7xl p-4">
          <DeskView />
        </main>
      )}
    </div>
  );
}
