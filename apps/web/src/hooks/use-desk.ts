import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Device, type Call } from '@twilio/voice-sdk';
import type {
  CheckinRound,
  DeskMessage,
  DeskQueueResponse,
  Dispatcher,
  DispatcherShiftState,
  Driver,
  EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { createSwarmClient, getStoredApiKey } from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import type { DriverDraft } from '../components/DriverRosterPanel';

export interface DeskController {
  readonly queue: DeskQueueResponse | null;
  readonly dispatchers: readonly Dispatcher[];
  readonly drivers: readonly Driver[];
  readonly activeRound: CheckinRound | null;
  readonly selectedItemId: string | null;
  readonly selectedItem: EscalationQueueItem | null;
  readonly thread: readonly DeskMessage[];
  readonly loading: boolean;
  readonly wakingUp: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly joinedItemId: string | null;
  readonly joinBusy: boolean;
  readonly canJoinSelected: boolean;
  readonly canLeaveSelected: boolean;
  readonly onShiftDispatcher: Dispatcher | null;
  readonly refresh: () => Promise<void>;
  readonly selectItem: (itemId: string) => void;
  readonly startRound: () => Promise<void>;
  readonly joinSelected: () => Promise<void>;
  readonly leaveSelected: () => Promise<void>;
  readonly reply: (body: string) => Promise<void>;
  readonly addDriver: (draft: DriverDraft) => Promise<void>;
  readonly removeDriver: (driverId: string) => Promise<void>;
  readonly toggleShift: (dispatcherId: string, state: DispatcherShiftState) => Promise<void>;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : UI_STRINGS.deskActionFailed;
}


const WAKEUP_MAX_ATTEMPTS = 6;
const WAKEUP_BASE_DELAY_MS = 1000;
const WAKEUP_MAX_DELAY_MS = 15000;
const WAKEUP_MAX_TOTAL_MS = 90000;

function hasStatus(err: unknown): err is { readonly status: unknown } {
  return typeof err === 'object' && err !== null && 'status' in err;
}

function isColdStartError(err: unknown): boolean {
  if (hasStatus(err)) {
    return err.status === 502 || err.status === 503;
  }
  return err instanceof TypeError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}
export function useDesk(): DeskController {
  const [queue, setQueue] = useState<DeskQueueResponse | null>(null);
  const [dispatchers, setDispatchers] = useState<readonly Dispatcher[]>([]);
  const [drivers, setDrivers] = useState<readonly Driver[]>([]);
  const [activeRound, setActiveRound] = useState<CheckinRound | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [thread, setThread] = useState<readonly DeskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const wakingUpRef = useRef(false);
  const setWaking = useCallback((value: boolean) => { wakingUpRef.current = value; setWakingUp(value); }, []);
  const [busy, setBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinedItemId, setJoinedItemId] = useState<string | null>(null);
  const mounted = useRef(true);
  const deviceRef = useRef<Device | null>(null);
  const connectionRef = useRef<Call | null>(null);
  const joinedIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      try { connectionRef.current?.disconnect(); } catch { /* ignore */ }
      try { deviceRef.current?.destroy(); } catch { /* ignore */ }
    };
  }, []);

  const client = useMemo<SwarmClient>(() => createSwarmClient(getStoredApiKey()), []);

  const loadOnce = useCallback(async () => {
    const [nextQueue, nextDispatchers, nextDrivers, roundResp] = await Promise.all([
      client.getDeskQueue(),
      client.listDispatchers(),
      client.listDrivers(),
      client.getActiveRound(),
    ]);
    if (!mounted.current) return;
    setQueue(nextQueue);
    setDispatchers(nextDispatchers.dispatchers);
    setDrivers(nextDrivers.drivers);
    setActiveRound(roundResp.round);
    setError(null);
  }, [client]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await loadOnce();
    } catch (err: unknown) {
      if (mounted.current && !wakingUpRef.current) setError(describeError(err));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [loadOnce]);

  useEffect(() => {
    let cancelled = false;
    const runInitialLoad = async (): Promise<void> => {
      const startedAt = Date.now();
      for (let attempt = 1; attempt <= WAKEUP_MAX_ATTEMPTS; attempt += 1) {
        if (cancelled || !mounted.current) return;
        setLoading(true);
        try {
          await loadOnce();
          if (!cancelled && mounted.current) {
            setWaking(false);
            setError(null);
          }
          return;
        } catch (err: unknown) {
          const canRetry =
            isColdStartError(err) &&
            attempt < WAKEUP_MAX_ATTEMPTS &&
            Date.now() - startedAt < WAKEUP_MAX_TOTAL_MS;
          if (!canRetry) {
            if (!cancelled && mounted.current) {
              setWaking(false);
              setError(describeError(err));
            }
            return;
          }
          if (!cancelled && mounted.current) {
            setWaking(true);
            setError(null);
          }
          const expDelay = Math.min(WAKEUP_MAX_DELAY_MS, WAKEUP_BASE_DELAY_MS * 2 ** (attempt - 1));
          const jitteredDelay = Math.floor(Math.random() * expDelay);
          await sleep(jitteredDelay);
        } finally {
          if (!cancelled && mounted.current) setLoading(false);
        }
      }
      if (!cancelled && mounted.current) {
        setWaking(false);
        setError(UI_STRINGS.deskActionFailed);
      }
    };
    void runInitialLoad();
    return () => { cancelled = true; };
  }, [loadOnce]);

  // poll queue
  useEffect(() => {
    const id = window.setInterval(() => { void refresh(); }, 4000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const selectedItem = queue?.items.find((item) => item.id === selectedItemId) ?? null;
  const onShiftDispatcher = dispatchers.find((d) => d.shift_state === 'ON_SHIFT') ?? null;

  const loadThread = useCallback(async (itemId: string) => {
    try {
      const response = await client.listDeskThread(itemId);
      if (mounted.current && selectedItemId === itemId) {
        setThread(response.messages);
      }
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
    }
  }, [client, selectedItemId]);

  const selectItem = useCallback((itemId: string) => {
    setSelectedItemId(itemId);
    setThread([]);
    void client.listDeskThread(itemId).then((response) => {
      if (mounted.current) setThread(response.messages);
    }).catch((err: unknown) => {
      if (mounted.current) setError(describeError(err));
    });
  }, [client]);

  // poll thread for selected open item
  useEffect(() => {
    if (!selectedItemId || !selectedItem || selectedItem.state === 'CLOSED') return;
    const id = window.setInterval(() => { void loadThread(selectedItemId); }, 2000);
    return () => window.clearInterval(id);
  }, [selectedItemId, selectedItem, loadThread]);

  const run = useCallback(async (action: (active: SwarmClient) => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action(client);
      await refresh();
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, refresh]);

  const startRound = useCallback(async () => {
    await run(async (active) => { await active.startRound({ milestone: 'in_transit' }); });
  }, [run]);

  const ensureDevice = useCallback(async (token: string, identity: string) => {
    if (deviceRef.current && joinedIdentityRef.current === identity) {
      deviceRef.current.updateToken(token);
      return deviceRef.current;
    }
    if (deviceRef.current) {
      try { deviceRef.current.destroy(); } catch { /* ignore */ }
      deviceRef.current = null;
    }
    const device = new Device(token, { logLevel: 1 });
    await device.register();
    deviceRef.current = device;
    joinedIdentityRef.current = identity;
    return device;
  }, []);

  const joinSelected = useCallback(async () => {
    if (!selectedItem || !onShiftDispatcher) return;
    setJoinBusy(true);
    setError(null);
    try {
      const resp = await client.joinDeskItem(selectedItem.id, { dispatcher_id: onShiftDispatcher.id });
      const device = await ensureDevice(resp.token, resp.identity);
      const conn = await device.connect({ params: { queueItemId: selectedItem.id } });
      connectionRef.current = conn;
      conn.on('disconnect', () => {
        if (mounted.current) setJoinedItemId(null);
        connectionRef.current = null;
      });
      if (mounted.current) setJoinedItemId(selectedItem.id);
      await refresh();
      await loadThread(selectedItem.id);
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
    } finally {
      if (mounted.current) setJoinBusy(false);
    }
  }, [selectedItem, onShiftDispatcher, client, ensureDevice, refresh, loadThread]);

  const leaveSelected = useCallback(async () => {
    if (!selectedItem || !onShiftDispatcher) return;
    setJoinBusy(true);
    setError(null);
    try {
      try { connectionRef.current?.disconnect(); } catch { /* ignore */ }
      connectionRef.current = null;
      await client.leaveDeskItem(selectedItem.id, { dispatcher_id: onShiftDispatcher.id });
      if (mounted.current) setJoinedItemId(null);
      await refresh();
      await loadThread(selectedItem.id);
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
    } finally {
      if (mounted.current) setJoinBusy(false);
    }
  }, [selectedItem, onShiftDispatcher, client, refresh, loadThread]);

  const reply = useCallback(async (body: string) => {
    const itemId = selectedItemId;
    if (!itemId) return;
    setBusy(true);
    setError(null);
    try {
      await client.postDeskMessage(itemId, { author: 'DISPATCHER', body });
      const response = await client.listDeskThread(itemId);
      if (mounted.current) setThread(response.messages);
      await refresh();
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
      throw err;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, selectedItemId, refresh]);

  const addDriver = useCallback((draft: DriverDraft) => run(async (active) => {
    const loadId = draft.loadId.trim();
    await active.addDriver({
      phone: draft.phone,
      display_name: draft.displayName,
      ...(loadId.length > 0 ? { load_id: loadId } : {}),
    });
  }), [run]);

  const removeDriver = useCallback((driverId: string) => run(async (active) => {
    await active.removeDriver(driverId);
  }), [run]);

  const toggleShift = useCallback((dispatcherId: string, state: DispatcherShiftState) => run(async (active) => {
    await active.setDispatcherShift(dispatcherId, { state });
  }), [run]);

  const canJoinSelected = !!selectedItem && !!onShiftDispatcher && selectedItem.state !== 'CLOSED' && joinedItemId !== selectedItem.id && (!selectedItem.claimed_by || selectedItem.claimed_by === onShiftDispatcher.id);
  const canLeaveSelected = !!selectedItem && !!onShiftDispatcher && joinedItemId === selectedItem.id;

  return {
    queue,
    dispatchers,
    drivers,
    activeRound,
    selectedItemId,
    selectedItem,
    thread,
    loading,
    wakingUp,
    busy,
    error,
    joinedItemId,
    joinBusy,
    canJoinSelected,
    canLeaveSelected,
    onShiftDispatcher,
    refresh,
    selectItem,
    startRound,
    joinSelected,
    leaveSelected,
    reply,
    addDriver,
    removeDriver,
    toggleShift,
  };
}
