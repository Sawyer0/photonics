import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  DeskMessage,
  DeskQueueResponse,
  Dispatcher,
  DispatcherShiftState,
  Driver,
  EscalationQueueItem,
} from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';
import { createSwarmClient, getStoredApiKey, isDemoAuthEnabled, saveStoredApiKey } from '../lib/swarm-client';
import { UI_STRINGS } from '../strings';
import type { DriverDraft } from '../components/DriverRosterPanel';

export interface DeskController {
  readonly apiKeyDraft: string;
  readonly apiKeyReady: boolean;
  readonly onApiKeyDraftChange: (value: string) => void;
  readonly onApiKeySubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly queue: DeskQueueResponse | null;
  readonly dispatchers: readonly Dispatcher[];
  readonly drivers: readonly Driver[];
  readonly selectedItemId: string | null;
  readonly selectedItem: EscalationQueueItem | null;
  readonly thread: readonly DeskMessage[];
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  readonly selectItem: (itemId: string) => void;
  readonly takeItem: (itemId: string, dispatcherId: string) => Promise<void>;
  readonly reassignItem: (itemId: string, dispatcherId: string) => Promise<void>;
  readonly callbackItem: (itemId: string) => Promise<void>;
  readonly reply: (body: string) => Promise<void>;
  readonly addDriver: (draft: DriverDraft) => Promise<void>;
  readonly removeDriver: (driverId: string) => Promise<void>;
  readonly toggleShift: (
    dispatcherId: string,
    state: DispatcherShiftState,
  ) => Promise<void>;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : UI_STRINGS.deskActionFailed;
}

export function useDesk(): DeskController {
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getStoredApiKey());
  const [apiKey, setApiKey] = useState(() => getStoredApiKey());
  const [queue, setQueue] = useState<DeskQueueResponse | null>(null);
  const [dispatchers, setDispatchers] = useState<readonly Dispatcher[]>([]);
  const [drivers, setDrivers] = useState<readonly Driver[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [thread, setThread] = useState<readonly DeskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const client = useMemo<SwarmClient | null>(() => {
    const key = apiKey.trim();
    return key.length > 0 || isDemoAuthEnabled() ? createSwarmClient(key) : null;
  }, [apiKey]);

  const refresh = useCallback(async () => {
    if (client === null) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [nextQueue, nextDispatchers, nextDrivers] = await Promise.all([
        client.getDeskQueue(),
        client.listDispatchers(),
        client.listDrivers(),
      ]);
      if (!mounted.current) {
        return;
      }
      setQueue(nextQueue);
      setDispatchers(nextDispatchers.dispatchers);
      setDrivers(nextDrivers.drivers);
    } catch (err: unknown) {
      if (mounted.current) {
        setError(describeError(err));
      }
    } finally {
      if (mounted.current) {
        setLoading(false);
      }
    }
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (action: (active: SwarmClient) => Promise<void>) => {
      if (client === null) {
        return;
      }
      setBusy(true);
      setError(null);
      try {
        await action(client);
        await refresh();
      } catch (err: unknown) {
        if (mounted.current) {
          setError(describeError(err));
        }
      } finally {
        if (mounted.current) {
          setBusy(false);
        }
      }
    },
    [client, refresh],
  );

  const selectItem = useCallback(
    (itemId: string) => {
      setSelectedItemId(itemId);
      setThread([]);
      if (client === null) {
        return;
      }
      void client
        .listDeskThread(itemId)
        .then((response) => {
          if (mounted.current) {
            setThread(response.messages);
          }
        })
        .catch((err: unknown) => {
          if (mounted.current) {
            setError(describeError(err));
          }
        });
    },
    [client],
  );

  const takeItem = useCallback(
    (itemId: string, dispatcherId: string) =>
      run(async (active) => {
        await active.takeDeskItem(itemId, { dispatcher_id: dispatcherId });
      }),
    [run],
  );

  const reassignItem = useCallback(
    (itemId: string, dispatcherId: string) =>
      run(async (active) => {
        await active.reassignDeskItem(itemId, { dispatcher_id: dispatcherId });
      }),
    [run],
  );

  const callbackItem = useCallback(
    (itemId: string) =>
      run(async (active) => {
        await active.callbackDeskItem(itemId, {});
      }),
    [run],
  );

  const reply = useCallback(
    async (body: string) => {
      const itemId = selectedItemId;
      if (client === null || itemId === null) {
        return;
      }
      setBusy(true);
      setError(null);
      try {
        await client.postDeskMessage(itemId, { author: 'DISPATCHER', body });
        const response = await client.listDeskThread(itemId);
        if (mounted.current) {
          setThread(response.messages);
        }
        await refresh();
      } catch (err: unknown) {
        if (mounted.current) {
          setError(describeError(err));
        }
        throw err;
      } finally {
        if (mounted.current) {
          setBusy(false);
        }
      }
    },
    [client, selectedItemId, refresh],
  );

  const addDriver = useCallback(
    (draft: DriverDraft) =>
      run(async (active) => {
        const loadId = draft.loadId.trim();
        await active.addDriver({
          phone: draft.phone,
          display_name: draft.displayName,
          ...(loadId.length > 0 ? { load_id: loadId } : {}),
        });
      }),
    [run],
  );

  const removeDriver = useCallback(
    (driverId: string) =>
      run(async (active) => {
        await active.removeDriver(driverId);
      }),
    [run],
  );

  const toggleShift = useCallback(
    (dispatcherId: string, state: DispatcherShiftState) =>
      run(async (active) => {
        await active.setDispatcherShift(dispatcherId, { state });
      }),
    [run],
  );

  const selectedItem =
    queue?.items.find((item) => item.id === selectedItemId) ?? null;

  const onApiKeySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = apiKeyDraft.trim();
    saveStoredApiKey(trimmed);
    setApiKey(trimmed);
  };

  return {
    apiKeyDraft,
    apiKeyReady: apiKey.trim().length > 0 || isDemoAuthEnabled(),
    onApiKeyDraftChange: setApiKeyDraft,
    onApiKeySubmit,
    queue,
    dispatchers,
    drivers,
    selectedItemId,
    selectedItem,
    thread,
    loading,
    busy,
    error,
    refresh,
    selectItem,
    takeItem,
    reassignItem,
    callbackItem,
    reply,
    addDriver,
    removeDriver,
    toggleShift,
  };
}
