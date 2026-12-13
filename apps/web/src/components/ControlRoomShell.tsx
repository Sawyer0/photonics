import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { DeskView } from './DeskView';
import { SwarmControlRoom } from './SwarmControlRoom';
import { UI_STRINGS } from '../strings';

type ControlRoomTab = 'SWARM' | 'DESK';

const TAB_CLASS =
  'rounded-sm border border-transparent px-3 py-1.5 text-xs font-semibold text-ink-muted outline-none transition-colors duration-[120ms] hover:text-ink data-[selected]:border-accent data-[selected]:bg-accent-quiet data-[selected]:text-ink data-[focus-visible]:ring-2 data-[focus-visible]:ring-accent';

export function ControlRoomShell() {
  const [tab, setTab] = useState<ControlRoomTab>('SWARM');
  return (
    <Tabs
      selectedKey={tab}
      onSelectionChange={(key) => setTab(key === 'DESK' ? 'DESK' : 'SWARM')}
      className="min-h-screen bg-canvas text-ink"
    >
      <TabList
        aria-label={UI_STRINGS.appTitle}
        className="flex gap-2 border-b border-line bg-panel px-4 py-2"
      >
        <Tab id="SWARM" className={TAB_CLASS}>
          {UI_STRINGS.tabSwarm}
        </Tab>
        <Tab id="DESK" className={TAB_CLASS}>
          {UI_STRINGS.tabDesk}
        </Tab>
      </TabList>
      <TabPanel id="SWARM">
        <SwarmControlRoom />
      </TabPanel>
      <TabPanel id="DESK" className="mx-auto max-w-7xl p-4">
        <DeskView />
      </TabPanel>
    </Tabs>
  );
}
