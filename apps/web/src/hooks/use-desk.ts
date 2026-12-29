import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CheckinRound,
  DeskFollowupsResponse,
  DeskMessage,
  DeskMessageDelivery,
  DeskQueueResponse,
  Dispatcher,
  DispatcherShiftState,
  Driver,
  EscalationQueueItem,
} from '@swarm-voice/contracts';
import { SwarmApiError, type SwarmClient } from '@swarm-voice/sdk';
import { createSwarmClient, getStoredApiKey } from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import { TERMINAL_CALL_STATUSES } from '../components/CallStatusBadge';
import type { DriverDraft } from '../components/DriverRosterPanel';
import { useDeskVoiceConnection } from './use-desk-voice-connection';

export interface DeskController {
  readonly queue: DeskQueueResponse | null;
  readonly dispatchers: readonly Dispatcher[];
  readonly drivers: readonly Driver[];
  readonly activeRound: CheckinRound | null;
  readonly followups: DeskFollowupsResponse;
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
  readonly activeDispatcher: Dispatcher | null;
  readonly restoringDispatcher: boolean;
  readonly onShiftDispatcher: Dispatcher | null;
  readonly selectDispatcher: (dispatcherId: string) => void;
  readonly createDispatcher: (displayName: string) => Promise<boolean>;
  readonly refresh: () => Promise<void>;
  readonly selectItem: (itemId: string) => void;
  readonly startRound: (driverIds?: readonly string[]) => Promise<boolean>;
  readonly endRoundCall: (targetCallId: string) => Promise<void>;
  readonly cancelFollowupCallback: (timerId: string) => Promise<void>;
  readonly relayToCalls: (targetCallIds: readonly string[], message: string) => Promise<number>;
  readonly joinSelected: () => Promise<void>;
  readonly leaveSelected: () => Promise<void>;
  readonly reply: (body: string) => Promise<DeskMessageDelivery>;
  readonly addDriver: (draft: DriverDraft) => Promise<boolean>;
  readonly removeDriver: (driverId: string) => Promise<void>;
  readonly toggleShift: (dispatcherId: string, state: DispatcherShiftState) => Promise<void>;
}

const WAKEUP_MAX_ATTEMPTS = 6;
const WAKEUP_BASE_DELAY_MS = 1000;
const WAKEUP_MAX_DELAY_MS = 15000;
const WAKEUP_MAX_TOTAL_MS = 90000;

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : UI_STRINGS.deskActionFailed;
}

function isColdStartError(err: unknown): boolean {
  if (err instanceof SwarmApiError) {
    return err.statusCode === 502 || err.statusCode === 503;
  }
  return err instanceof TypeError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

const ACTIVE_DISPATCHER_STORAGE_KEY = 'swarm-voice-active-dispatcher';

function readStoredDispatcherId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(ACTIVE_DISPATCHER_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function useDesk(): DeskController {
  const [queue, setQueue] = useState<DeskQueueResponse | null>(null);
  const [dispatchers, setDispatchers] = useState<readonly Dispatcher[]>([]);
  const [activeDispatcherId, setActiveDispatcherId] = useState<string | null>(
    readStoredDispatcherId,
  );
  const [drivers, setDrivers] = useState<readonly Driver[]>([]);
  const [activeRound, setActiveRound] = useState<CheckinRound | null>(null);
  const [followups, setFollowups] = useState<DeskFollowupsResponse>({
    callbacks: [],
    voicemails: [],
  });
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const selectedItemIdRef = useRef<string | null>(null);
  const [thread, setThread] = useState<readonly DeskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const wakingUpRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const setWaking = useCallback((value: boolean) => {
    wakingUpRef.current = value;
    setWakingUp(value);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const client = useMemo<SwarmClient>(() => createSwarmClient(getStoredApiKey()), []);

  const loadOnce = useCallback(async () => {
    const [nextQueue, nextDispatchers, nextDrivers, roundResp, followupsResp] = await Promise.all([
      client.getDeskQueue(),
      client.listDispatchers(),
      client.listDrivers(),
      client.getActiveRound(),
      typeof client.getFollowups === 'function'
        ? client.getFollowups().catch((): DeskFollowupsResponse => ({ callbacks: [], voicemails: [] }))
        : Promise.resolve<DeskFollowupsResponse>({ callbacks: [], voicemails: [] }),
    ]);
    if (!mounted.current) return;
    setQueue(nextQueue);
    setDispatchers(nextDispatchers.dispatchers);
    setActiveDispatcherId((prev) => {
      if (
        prev !== null &&
        nextDispatchers.dispatchers.length > 0 &&
        !nextDispatchers.dispatchers.some((d) => d.id === prev)
      ) {
        try {
          window.localStorage.removeItem(ACTIVE_DISPATCHER_STORAGE_KEY);
        } catch {
          // Ignore storage access errors.
        }
        return null;
      }
      return prev;
    });
    setDrivers(nextDrivers.drivers);
    setActiveRound(roundResp.round);
    setFollowups(followupsResp);
    setError(null);
  }, [client]);

  const refresh = useCallback(async () => {
    try {
      await loadOnce();
    } catch (err: unknown) {
      if (mounted.current && !wakingUpRef.current) setError(describeError(err));
    }
  }, [loadOnce]);

  const activeDispatcherIdRef = useRef<string | null>(activeDispatcherId);
  activeDispatcherIdRef.current = activeDispatcherId;

  useEffect(() => {
    let cancelled = false;
    let intervalId: number | undefined;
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
          await sleep(Math.floor(Math.random() * expDelay));
        } finally {
          if (!cancelled && mounted.current) setLoading(false);
        }
      }
      if (!cancelled && mounted.current) {
        setWaking(false);
        setError(UI_STRINGS.deskActionFailed);
      }
    };
    void runInitialLoad().finally(() => {
      if (!cancelled) {
        intervalId = window.setInterval(() => {
          if (activeDispatcherIdRef.current !== null) {
            void refresh();
          }
        }, 4000);
      }
    });
    return () => {
      cancelled = true;
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, [loadOnce, refresh, setWaking]);

  const selectedItem = queue?.items.find((item) => item.id === selectedItemId) ?? null;
  const activeDispatcher =
    activeDispatcherId !== null
      ? (dispatchers.find((d) => d.id === activeDispatcherId) ?? null)
      : null;
  const restoringDispatcher =
    activeDispatcherId !== null && dispatchers.length === 0 && error === null;
  const onShiftDispatcher =
    activeDispatcher !== null && activeDispatcher.shift_state === 'ON_SHIFT'
      ? activeDispatcher
      : null;

  const selectDispatcher = useCallback((dispatcherId: string) => {
    setActiveDispatcherId(dispatcherId);
    try {
      window.localStorage.setItem(ACTIVE_DISPATCHER_STORAGE_KEY, dispatcherId);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const loadThread = useCallback(async (itemId: string) => {
    try {
      const response = await client.listDeskThread(itemId);
      if (mounted.current && selectedItemIdRef.current === itemId) {
        setThread(response.messages);
      }
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
    }
  }, [client]);

  const selectItem = useCallback((itemId: string) => {
    selectedItemIdRef.current = itemId;
    setSelectedItemId(itemId);
    setThread([]);
    void client.listDeskThread(itemId)
      .then((response) => {
        if (mounted.current && selectedItemIdRef.current === itemId) {
          setThread(response.messages);
        }
      })
      .catch((err: unknown) => {
        if (mounted.current) setError(describeError(err));
      });
  }, [client]);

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

  const voice = useDeskVoiceConnection({
    client,
    selectedItem,
    onShiftDispatcher,
    mounted,
    refresh,
    loadThread,
    setError,
    describeError,
  });

  const startRound = useCallback(async (driverIds?: readonly string[]): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const res = await client.startRound({
        milestone: 'in_transit',
        ...(driverIds !== undefined && driverIds.length > 0 ? { driver_ids: [...driverIds] } : {}),
      });
      if (mounted.current) {
        setActiveRound(res.round);
      }
      void refresh();
      return true;
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, refresh]);

  const endRoundCall = useCallback(
    (targetCallId: string) =>
      run(async (active) => {
        await active.endRoundCall(targetCallId);
      }),
    [run],
  );

  const cancelFollowupCallback = useCallback(
    (timerId: string) =>
      run(async (active) => {
        await active.cancelFollowupCallback(timerId);
      }),
    [run],
  );

  const relayToCalls = useCallback(
    async (targetCallIds: readonly string[], message: string): Promise<number> => {
      const trimmed = message.trim();
      if (targetCallIds.length === 0 || trimmed.length === 0) return 0;
      setBusy(true);
      setError(null);
      try {
        const result = await client.relayToCalls({
          target_call_ids: [...targetCallIds],
          message: trimmed,
        });
        return result.relayed_call_ids.length;
      } catch (err: unknown) {
        if (mounted.current) setError(describeError(err));
        throw err;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [client],
  );

  const reply = useCallback(async (body: string): Promise<DeskMessageDelivery> => {
    const itemId = selectedItemId;
    if (!itemId) return 'note_only';
    setBusy(true);
    setError(null);
    try {
      const created = await client.postDeskMessage(itemId, { author: 'DISPATCHER', body });
      const response = await client.listDeskThread(itemId);
      if (mounted.current && selectedItemIdRef.current === itemId) setThread(response.messages);
      await refresh();
      return created.delivered_via ?? 'note_only';
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
      throw err;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, selectedItemId, refresh]);

  const addDriver = useCallback(async (draft: DriverDraft): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const loadId = draft.loadId.trim();
      await client.addDriver({
        phone: draft.phone,
        display_name: draft.displayName,
        ...(loadId.length > 0 ? { load_id: loadId } : {}),
      });
      await refresh();
      return true;
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, refresh]);

  const removeDriver = useCallback((driverId: string) => run(async (active) => { await active.removeDriver(driverId); }), [run]);
  const toggleShift = useCallback(
    async (dispatcherId: string, state: DispatcherShiftState): Promise<void> => {
      if (state !== 'OFF_SHIFT') {
        await run(async (active) => {
          await active.setDispatcherShift(dispatcherId, { state });
        });
        return;
      }

      setBusy(true);
      setError(null);
      try {
        if (voice.joinedItemId !== null) {
          await voice.leaveSelected();
        }
        const liveTargets =
          activeRound?.targets.filter(
            (target) => !TERMINAL_CALL_STATUSES.has(target.call_status),
          ) ?? [];
        if (liveTargets.length > 0) {
          await Promise.allSettled(
            liveTargets.map((target) => client.endRoundCall(target.target_call_id)),
          );
        }
        await client.setDispatcherShift(dispatcherId, { state: 'OFF_SHIFT' });
        try {
          window.localStorage.removeItem(ACTIVE_DISPATCHER_STORAGE_KEY);
        } catch {
          // Ignore storage access errors.
        }
        if (mounted.current) {
          selectedItemIdRef.current = null;
          setSelectedItemId(null);
          setThread([]);
          setActiveRound(null);
          setActiveDispatcherId(null);
        }
      } catch (err: unknown) {
        if (mounted.current) setError(describeError(err));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [run, voice, activeRound, client],
  );

  const createDispatcher = useCallback(async (displayName: string): Promise<boolean> => {
    const trimmed = displayName.trim();
    if (trimmed.length === 0) return false;
    setBusy(true);
    setError(null);
    try {
      const created = await client.createDispatcher({ display_name: trimmed });
      await refresh();
      if (mounted.current) {
        selectDispatcher(created.id);
      }
      return true;
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [client, refresh, selectDispatcher]);

  const canJoinSelected = !!selectedItem && !!onShiftDispatcher && selectedItem.state !== 'CLOSED'
    && voice.joinedItemId !== selectedItem.id && (!selectedItem.claimed_by || selectedItem.claimed_by === onShiftDispatcher.id);
  const canLeaveSelected = !!selectedItem && !!onShiftDispatcher && voice.joinedItemId === selectedItem.id;

  return {
    queue,
    dispatchers,
    drivers,
    activeRound,
    followups,
    selectedItemId,
    selectedItem,
    thread,
    loading,
    wakingUp,
    busy,
    error,
    joinedItemId: voice.joinedItemId,
    joinBusy: voice.joinBusy,
    canJoinSelected,
    canLeaveSelected,
    activeDispatcher,
    restoringDispatcher,
    onShiftDispatcher,
    selectDispatcher,
    createDispatcher,
    refresh,
    selectItem,
    startRound,
    endRoundCall,
    cancelFollowupCallback,
    relayToCalls,
    joinSelected: voice.joinSelected,
    leaveSelected: voice.leaveSelected,
    reply,
    addDriver,
    removeDriver,
    toggleShift,
  };
}
