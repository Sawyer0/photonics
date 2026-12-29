import { type Call, Device } from '@twilio/voice-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSandboxVoiceToken } from '../lib/voice-token';
import { UI_STRINGS } from '../strings';

export const MAX_BROWSER_LINES = 3;

export type BrowserLineStatus =
  | 'INITIALIZING'
  | 'READY'
  | 'RINGING'
  | 'CONNECTED'
  | 'ERROR';

export interface BrowserLine {
  readonly id: string;
  readonly identity: string;
  readonly status: BrowserLineStatus;
  readonly muted: boolean;
  readonly errorMessage: string | null;
}

interface ManagedLineRuntime {
  readonly device: Device;
  activeCall: Call | null;
}

export interface BrowserLinesController {
  readonly lines: readonly BrowserLine[];
  readonly adding: boolean;
  readonly addLine: (apiKey: string) => Promise<void>;
  readonly answerLine: (lineId: string) => void;
  readonly toggleMute: (lineId: string) => void;
  readonly hangupLine: (lineId: string) => void;
  readonly removeLine: (lineId: string) => void;
  readonly clearLines: () => void;
}

export function useBrowserLines(): BrowserLinesController {
  const [lines, setLines] = useState<readonly BrowserLine[]>([]);
  const [adding, setAdding] = useState(false);
  const runtimeRef = useRef<Map<string, ManagedLineRuntime>>(new Map());
  const reservedIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  const updateLine = useCallback(
    (lineId: string, updater: (line: BrowserLine) => BrowserLine) => {
      setLines((prev) =>
        prev.map((line) => (line.id === lineId ? updater(line) : line)),
      );
    },
    [],
  );

  const addLine = useCallback(
    async (apiKey: string) => {
      if (reservedIdsRef.current.size >= MAX_BROWSER_LINES) {
        return;
      }
      let slot = 1;
      while (reservedIdsRef.current.has(`browser-line-${slot}`)) {
        slot += 1;
      }
      const lineId = `browser-line-${slot}`;
      const identity = `client:${lineId}`;
      reservedIdsRef.current.add(lineId);

      setAdding(true);
      setLines((prev) => [
        ...prev,
        {
          id: lineId,
          identity,
          status: 'INITIALIZING',
          muted: false,
          errorMessage: null,
        },
      ]);

      try {
        const { token } = await fetchSandboxVoiceToken(apiKey, lineId);
        if (!mountedRef.current) {
          return;
        }
        const device = new Device(token, { logLevel: 1 });
        const runtime: ManagedLineRuntime = { device, activeCall: null };
        runtimeRef.current.set(lineId, runtime);

        device.on('registered', () => {
          updateLine(lineId, (line) => ({
            ...line,
            status: 'READY',
            errorMessage: null,
          }));
        });

        device.on('error', (err) => {
          updateLine(lineId, (line) => ({
            ...line,
            status: 'ERROR',
            errorMessage: err.message,
          }));
        });

        device.on('incoming', (call) => {
          runtime.activeCall = call;
          updateLine(lineId, (line) => ({
            ...line,
            status: 'RINGING',
            muted: false,
          }));

          call.on('accept', () => {
            updateLine(lineId, (line) => ({
              ...line,
              status: 'CONNECTED',
            }));
          });

          const resetToReady = () => {
            runtime.activeCall = null;
            updateLine(lineId, (line) => ({
              ...line,
              status: 'READY',
              muted: false,
            }));
          };

          call.on('disconnect', resetToReady);
          call.on('cancel', resetToReady);
          call.on('reject', resetToReady);
        });

        await device.register();
      } catch (err: unknown) {
        if (mountedRef.current) {
          updateLine(lineId, (line) => ({
            ...line,
            status: 'ERROR',
            errorMessage:
              err instanceof Error ? err.message : UI_STRINGS.registerBrowserLineFailedError,
          }));
        }
      } finally {
        if (mountedRef.current) {
          setAdding(false);
        }
      }
    },
    [updateLine],
  );

  const answerLine = useCallback((lineId: string) => {
    const runtime = runtimeRef.current.get(lineId);
    if (runtime?.activeCall) {
      runtime.activeCall.accept();
    }
  }, []);

  const toggleMute = useCallback(
    (lineId: string) => {
      const runtime = runtimeRef.current.get(lineId);
      const activeCall = runtime?.activeCall;
      if (!activeCall) {
        return;
      }
      const nextMuted = !activeCall.isMuted();
      activeCall.mute(nextMuted);
      updateLine(lineId, (line) => ({
        ...line,
        muted: nextMuted,
      }));
    },
    [updateLine],
  );

  const hangupLine = useCallback((lineId: string) => {
    const runtime = runtimeRef.current.get(lineId);
    if (runtime?.activeCall) {
      runtime.activeCall.disconnect();
    }
  }, []);

  const removeLine = useCallback((lineId: string) => {
    const runtime = runtimeRef.current.get(lineId);
    if (runtime !== undefined) {
      runtime.device.destroy();
      runtimeRef.current.delete(lineId);
    }
    reservedIdsRef.current.delete(lineId);
    setLines((prev) => prev.filter((line) => line.id !== lineId));
  }, []);

  const clearLines = useCallback(() => {
    for (const runtime of runtimeRef.current.values()) {
      runtime.device.destroy();
    }
    runtimeRef.current.clear();
    reservedIdsRef.current.clear();
    setLines([]);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const runtimes = runtimeRef.current;
    const reservedIds = reservedIdsRef.current;
    return () => {
      mountedRef.current = false;
      for (const runtime of runtimes.values()) {
        runtime.device.destroy();
      }
      runtimes.clear();
      reservedIds.clear();
    };
  }, []);

  return {
    lines,
    adding,
    addLine,
    answerLine,
    toggleMute,
    hangupLine,
    removeLine,
    clearLines,
  };
}
