import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
  CallCheckpoint,
  CampaignSpec,
  SharedBlackboard,
} from '@swarm-voice/contracts';

export const MAX_MALFORMED_FRAMES = 10;

/** Call statuses that must never be rehydrated for a new relay session. */
export const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
]);

export interface RelayWebSocket {
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'close', listener: () => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RelayWebSocketServer {
  on(event: 'connection', listener: (ws: RelayWebSocket, req: IncomingMessage) => void): void;
  emit(event: 'connection', ws: RelayWebSocket, req: IncomingMessage): boolean;
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    callback: (ws: RelayWebSocket) => void,
  ): void;
}

export interface RelayRehydrationSource {
  getCheckpoint(targetCallId: string): Promise<CallCheckpoint | undefined>;
  getCampaignSpec(campaignId: string): Promise<CampaignSpec | undefined>;
  getBlackboard(campaignId: string): Promise<SharedBlackboard>;
}

/**
 * Converts the public HTTP base URL into its `wss://` equivalent. The request
 * path is appended later by the signature verifier, exactly once.
 */
export function buildWssBaseUrl(publicBaseUrl: string): string | undefined {
  const base = publicBaseUrl.endsWith('/') ? publicBaseUrl.slice(0, -1) : publicBaseUrl;
  if (!base.startsWith('https://') && !base.startsWith('wss://')) {
    return undefined;
  }
  const scheme = base.startsWith('wss://') ? 'wss://' : 'https://';
  return `wss://${base.slice(scheme.length)}`;
}
