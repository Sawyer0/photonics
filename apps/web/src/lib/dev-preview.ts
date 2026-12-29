import { useCallback, useState } from 'react';
import type {
  CheckinRound,
  DeskFollowupsResponse,
  DeskMessage,
  DeskMessageDelivery,
  Dispatcher,
  DispatcherShiftState,
  Driver,
  EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { DriverDraft } from '../components/DriverRosterPanel';
import {
  MAX_BROWSER_LINES,
  type BrowserLine,
  type BrowserLinesController,
} from '../hooks/use-browser-lines';
import type { DeskController } from '../hooks/use-desk';

export function isDevPreviewEnabled(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return (
    params.get('walkthrough') === '1' ||
    (import.meta.env.DEV && params.get('preview') === 'active')
  );
}

const INITIAL_DISPATCHERS: readonly Dispatcher[] = [
  {
    id: 'dsp_avery',
    user_key: 'avery',
    display_name: 'Avery Chen',
    lane_set: ['MIDWEST'],
    active_call_id: null,
    shift_state: 'ON_SHIFT',
  },
  {
    id: 'dsp_jordan',
    user_key: 'jordan',
    display_name: 'Jordan Ruiz',
    lane_set: ['SOUTH'],
    active_call_id: null,
    shift_state: 'ON_SHIFT',
  },
  {
    id: 'dsp_samira',
    user_key: 'samira',
    display_name: 'Samira Patel',
    lane_set: ['WEST'],
    active_call_id: null,
    shift_state: 'OFF_SHIFT',
  },
];

const INITIAL_DRIVERS: readonly Driver[] = [
  {
    id: 'drv_marcus',
    phone_e164: '+13125550148',
    display_name: 'Marcus Vance',
    carrier: 'Northstar Freight',
    load_id: 'LD-4821',
    lane: 'CHI-IND',
  },
  {
    id: 'drv_elena',
    phone_e164: '+14045550192',
    display_name: 'Elena Rostova',
    carrier: 'Piedmont Logistics',
    load_id: 'LD-4834',
    lane: 'ATL-CLT',
  },
  {
    id: 'drv_devon',
    phone_e164: '+12145550175',
    display_name: 'Devon Brooks',
    carrier: 'Lone Star Haul',
    load_id: 'LD-4819',
    lane: 'DAL-AUS',
  },
  {
    id: 'drv_priya',
    phone_e164: '+16025550133',
    display_name: 'Priya Nair',
    carrier: 'Sunbelt Carriers',
    load_id: 'LD-4840',
    lane: 'PHX-LAS',
  },
];

const INITIAL_ITEMS: readonly EscalationQueueItem[] = [
  {
    id: 'esc_1',
    call_id: 'call_1',
    load_id: 'LD-4821',
    driver_id: 'drv_marcus',
    driver_name: 'Marcus Vance',
    reason: 'Dock delay exceeds 45 min appointment buffer',
    summary: 'Receiving backed up at Dock 4',
    severity: 'RED',
    state: 'QUEUED',
    arrived_at: '2026-12-29T02:36:00.000Z',
    claimed_by: null,
    claimed_at: null,
    wait_seconds: 134,
    position: 1,
  },
  {
    id: 'esc_2',
    call_id: 'call_2',
    load_id: 'LD-4834',
    driver_id: 'drv_elena',
    driver_name: 'Elena Rostova',
    reason: 'After-hours gate code missing from dispatch sheet',
    summary: null,
    severity: 'AMBER',
    state: 'QUEUED',
    arrived_at: '2026-12-29T02:38:00.000Z',
    claimed_by: null,
    claimed_at: null,
    wait_seconds: 41,
    position: 2,
  },
  {
    id: 'esc_3',
    call_id: 'call_3',
    load_id: 'LD-4819',
    driver_id: 'drv_devon',
    driver_name: 'Devon Brooks',
    reason: 'Second check-in call went to voicemail',
    summary: null,
    severity: 'AMBER',
    state: 'QUEUED',
    arrived_at: '2026-12-29T02:39:00.000Z',
    claimed_by: null,
    claimed_at: null,
    wait_seconds: 18,
    position: 3,
  },
];

const INITIAL_THREADS: Readonly<Record<string, readonly DeskMessage[]>> = {
  esc_1: [
    {
      id: 'msg_1',
      queue_item_id: 'esc_1',
      author: 'AGENT',
      body: 'Marcus arrived at Dock 4 on time, but receiving estimates a 55-minute delay past the window.',
      created_at: '2026-12-29T02:36:12.000Z',
    },
    {
      id: 'msg_2',
      queue_item_id: 'esc_1',
      author: 'AGENT',
      body: 'Escalated for dispatcher review. Join the call or post a note with next steps.',
      created_at: '2026-12-29T02:37:04.000Z',
    },
  ],
  esc_2: [
    {
      id: 'msg_3',
      queue_item_id: 'esc_2',
      author: 'AGENT',
      body: 'Elena reached the north gate. No after-hours PIN is attached to LD-4834.',
      created_at: '2026-12-29T02:38:15.000Z',
    },
  ],
  esc_3: [
    {
      id: 'msg_4',
      queue_item_id: 'esc_3',
      author: 'AGENT',
      body: 'No answer — sent voicemail follow-up SMS for Load LD-4819.',
      created_at: '2026-12-29T02:39:08.000Z',
    },
  ],
};

function buildActiveRound(drivers: readonly Driver[]): CheckinRound {
  const statuses = ['IN_PROGRESS', 'AWAITING_USER_INFO', 'DIALING', 'COMPLETED'] as const;
  return {
    id: 'round_preview',
    campaign_id: 'camp_preview',
    milestone: 'in_transit',
    created_at: '2026-12-29T02:35:00.000Z',
    targets: drivers.map((driver, index) => ({
      driver_id: driver.id,
      driver_name: driver.display_name,
      phone_e164: driver.phone_e164,
      target_call_id: `call_${index + 1}`,
      call_status: statuses[index % statuses.length] ?? 'IN_PROGRESS',
    })),
  };
}

export function useDevPreviewDesk(initialDispatcherName?: string | null): DeskController {
  const [dispatchers, setDispatchers] = useState<readonly Dispatcher[]>(() => {
    const trimmed = initialDispatcherName?.trim() ?? '';
    if (trimmed.length === 0) {
      return INITIAL_DISPATCHERS;
    }
    const custom: Dispatcher = {
      id: 'dsp_you',
      user_key: trimmed.toLowerCase().replace(/[^a-z0-9]+/gu, '-'),
      display_name: trimmed,
      lane_set: [],
      active_call_id: null,
      shift_state: 'ON_SHIFT',
    };
    return [custom, ...INITIAL_DISPATCHERS];
  });
  const [drivers, setDrivers] = useState<readonly Driver[]>(INITIAL_DRIVERS);
  const [items] = useState<readonly EscalationQueueItem[]>(INITIAL_ITEMS);
  const [threads, setThreads] = useState<Readonly<Record<string, readonly DeskMessage[]>>>(
    INITIAL_THREADS,
  );
  const [activeRound, setActiveRound] = useState<CheckinRound | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(INITIAL_ITEMS[0]?.id ?? null);
  const [joinedItemId, setJoinedItemId] = useState<string | null>(null);
  const [activeDispatcherId, setActiveDispatcherId] = useState<string | null>(() => {
    const trimmed = initialDispatcherName?.trim() ?? '';
    return trimmed.length > 0 ? 'dsp_you' : (INITIAL_DISPATCHERS[0]?.id ?? null);
  });

  const selectedItem = items.find((item) => item.id === selectedItemId) ?? null;
  const activeDispatcher =
    dispatchers.find((d) => d.id === activeDispatcherId) ?? dispatchers[0] ?? null;
  const onShiftDispatcher =
    activeDispatcher !== null && activeDispatcher.shift_state === 'ON_SHIFT'
      ? activeDispatcher
      : null;

  const createDispatcher = useCallback(async (displayName: string): Promise<boolean> => {
    const trimmed = displayName.trim();
    if (trimmed.length === 0) return false;
    const id = `dsp_${Date.now()}`;
    const created: Dispatcher = {
      id,
      user_key: trimmed.toLowerCase().replace(/[^a-z0-9]+/gu, '-'),
      display_name: trimmed,
      lane_set: [],
      active_call_id: null,
      shift_state: 'ON_SHIFT',
    };
    setDispatchers((prev) => [...prev, created]);
    setActiveDispatcherId(id);
    return true;
  }, []);

  const [followups, setFollowups] = useState<DeskFollowupsResponse>({
    callbacks: [
      {
        id: 'cb_preview_1',
        kind: 'callback',
        driver_id: 'drv_devon',
        driver_name: 'Devon Brooks',
        phone_e164: '+12145550175',
        load_id: 'LD-4819',
        campaign_id: 'cmp_preview_1',
        target_call_id: 'cmp_preview_1:target_drv_devon',
        status: 'PENDING',
        scheduled_at: '2026-12-29T18:30:00.000Z',
        occurred_at: '2026-12-29T18:10:00.000Z',
        summary: 'Driver asked for a callback in 20 minutes after merging onto I-80.',
      },
    ],
    voicemails: [
      {
        id: 'vm_preview_1',
        kind: 'voicemail',
        driver_id: 'drv_priya',
        driver_name: 'Priya Nair',
        phone_e164: '+16025550133',
        load_id: 'LD-4840',
        campaign_id: 'cmp_preview_1',
        target_call_id: 'cmp_preview_1:target_drv_priya',
        status: 'COMPLETED',
        scheduled_at: null,
        occurred_at: '2026-12-29T18:05:00.000Z',
        summary: 'Voicemail reached on check-in; sent follow-up SMS requesting ETA.',
      },
    ],
  });

  const startRound = useCallback(async (driverIds?: readonly string[]): Promise<boolean> => {
    const selected =
      driverIds !== undefined && driverIds.length > 0
        ? drivers.filter((driver) => driverIds.includes(driver.id))
        : drivers;
    setActiveRound(buildActiveRound(selected));
    return true;
  }, [drivers]);

  const endRoundCall = useCallback(async (targetCallId: string) => {
    setActiveRound((prev) => {
      if (prev === null) return null;
      const nextTargets = prev.targets.map((target) =>
        target.target_call_id === targetCallId
          ? { ...target, call_status: 'ABORTED' as const }
          : target,
      );
      return { ...prev, targets: nextTargets };
    });
  }, []);

  const cancelFollowupCallback = useCallback(async (timerId: string) => {
    setFollowups((prev) => ({
      ...prev,
      callbacks: prev.callbacks.map((item) =>
        item.id === timerId ? { ...item, status: 'CANCELLED' } : item,
      ),
    }));
  }, []);

  const relayToCalls = useCallback(
    async (targetCallIds: readonly string[], message: string): Promise<number> => {
      if (message.trim().length === 0) return 0;
      return targetCallIds.length;
    },
    [],
  );

  const joinSelected = useCallback(async () => {
    if (selectedItemId !== null) setJoinedItemId(selectedItemId);
  }, [selectedItemId]);

  const leaveSelected = useCallback(async () => {
    setJoinedItemId(null);
  }, []);

  const reply = useCallback(
    async (body: string): Promise<DeskMessageDelivery> => {
      if (selectedItemId === null) return 'note_only';
      const next: DeskMessage = {
        id: `msg_${Date.now()}`,
        queue_item_id: selectedItemId,
        author: 'DISPATCHER',
        body,
        created_at: new Date().toISOString(),
        delivered_via: 'voice',
      };
      setThreads((prev) => ({
        ...prev,
        [selectedItemId]: [...(prev[selectedItemId] ?? []), next],
      }));
      return 'voice';
    },
    [selectedItemId],
  );

  const addDriver = useCallback(async (draft: DriverDraft): Promise<boolean> => {
    const loadId = draft.loadId.trim();
    const created: Driver = {
      id: `drv_${Date.now()}`,
      phone_e164: draft.phone.trim(),
      display_name: draft.displayName.trim(),
      carrier: null,
      load_id: loadId.length > 0 ? loadId : null,
      lane: null,
    };
    setDrivers((prev) => [...prev, created]);
    return true;
  }, []);

  const removeDriver = useCallback(async (driverId: string) => {
    setDrivers((prev) => prev.filter((d) => d.id !== driverId));
  }, []);

  const toggleShift = useCallback(async (dispatcherId: string, state: DispatcherShiftState) => {
    setDispatchers((prev) =>
      prev.map((d) => (d.id === dispatcherId ? { ...d, shift_state: state } : d)),
    );
    if (state === 'OFF_SHIFT') {
      setJoinedItemId(null);
      setActiveRound(null);
      setActiveDispatcherId(null);
    }
  }, []);

  const canJoinSelected =
    selectedItem !== null && onShiftDispatcher !== null && joinedItemId !== selectedItem.id;
  const canLeaveSelected =
    selectedItem !== null && onShiftDispatcher !== null && joinedItemId === selectedItem.id;

  return {
    queue: {
      items: [...items],
      on_shift: dispatchers.filter((d) => d.shift_state === 'ON_SHIFT'),
      active_calls: [],
    },
    dispatchers,
    drivers,
    activeRound,
    followups,
    selectedItemId,
    selectedItem,
    thread: selectedItemId !== null ? (threads[selectedItemId] ?? []) : [],
    loading: false,
    wakingUp: false,
    busy: false,
    error: null,
    joinedItemId,
    joinBusy: false,
    canJoinSelected,
    canLeaveSelected,
    activeDispatcher,
    restoringDispatcher: false,
    onShiftDispatcher,
    selectDispatcher: setActiveDispatcherId,
    createDispatcher,
    refresh: async () => undefined,
    selectItem: setSelectedItemId,
    startRound,
    endRoundCall,
    cancelFollowupCallback,
    relayToCalls,
    joinSelected,
    leaveSelected,
    reply,
    addDriver,
    removeDriver,
    toggleShift,
  };
}

const INITIAL_PREVIEW_LINES: readonly BrowserLine[] = [
  {
    id: 'browser-line-1',
    identity: 'client:browser-line-1',
    status: 'RINGING',
    muted: false,
    errorMessage: null,
  },
  {
    id: 'browser-line-2',
    identity: 'client:browser-line-2',
    status: 'READY',
    muted: false,
    errorMessage: null,
  },
];

export function usePreviewBrowserLines(): BrowserLinesController {
  const [lines, setLines] = useState<readonly BrowserLine[]>(INITIAL_PREVIEW_LINES);

  const addLine = useCallback(async () => {
    setLines((prev) => {
      if (prev.length >= MAX_BROWSER_LINES) {
        return prev;
      }
      const existing = new Set(prev.map((line) => line.id));
      let slot = 1;
      while (existing.has(`browser-line-${slot}`)) {
        slot += 1;
      }
      const id = `browser-line-${slot}`;
      return [
        ...prev,
        {
          id,
          identity: `client:${id}`,
          status: 'READY',
          muted: false,
          errorMessage: null,
        },
      ];
    });
  }, []);

  const answerLine = useCallback((lineId: string) => {
    setLines((prev) =>
      prev.map((line) => (line.id === lineId ? { ...line, status: 'CONNECTED' } : line)),
    );
  }, []);

  const toggleMute = useCallback((lineId: string) => {
    setLines((prev) =>
      prev.map((line) => (line.id === lineId ? { ...line, muted: !line.muted } : line)),
    );
  }, []);

  const hangupLine = useCallback((lineId: string) => {
    setLines((prev) =>
      prev.map((line) =>
        line.id === lineId ? { ...line, status: 'READY', muted: false } : line,
      ),
    );
  }, []);

  const removeLine = useCallback((lineId: string) => {
    setLines((prev) => prev.filter((line) => line.id !== lineId));
  }, []);

  const clearLines = useCallback(() => {
    setLines([]);
  }, []);

  return {
    lines,
    adding: false,
    addLine,
    answerLine,
    toggleMute,
    hangupLine,
    removeLine,
    clearLines,
  };
}
