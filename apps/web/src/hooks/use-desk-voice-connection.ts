import { useCallback, useEffect, useRef, useState } from 'react';
import { Device, type Call } from '@twilio/voice-sdk';
import type { Dispatcher, EscalationQueueItem } from '@swarm-voice/contracts';
import type { SwarmClient } from '@swarm-voice/sdk';

interface UseDeskVoiceConnectionOptions {
  readonly client: SwarmClient;
  readonly selectedItem: EscalationQueueItem | null;
  readonly onShiftDispatcher: Dispatcher | null;
  readonly mounted: React.MutableRefObject<boolean>;
  readonly refresh: () => Promise<void>;
  readonly loadThread: (itemId: string) => Promise<void>;
  readonly setError: (value: string | null) => void;
  readonly describeError: (err: unknown) => string;
}

export function useDeskVoiceConnection(options: UseDeskVoiceConnectionOptions) {
  const { client, selectedItem, onShiftDispatcher, mounted, refresh, loadThread, setError, describeError } = options;
  const [joinedItemId, setJoinedItemId] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const deviceRef = useRef<Device | null>(null);
  const connectionRef = useRef<Call | null>(null);
  const joinedIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      try { connectionRef.current?.disconnect(); } catch { /* ignore */ }
      try { deviceRef.current?.destroy(); } catch { /* ignore */ }
    };
  }, []);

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
  }, [selectedItem, onShiftDispatcher, client, ensureDevice, refresh, loadThread, mounted, setError, describeError]);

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
  }, [selectedItem, onShiftDispatcher, client, refresh, loadThread, mounted, setError, describeError]);

  return { joinedItemId, joinBusy, joinSelected, leaveSelected };
}
