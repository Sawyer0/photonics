import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../infra/clock.js';
import { AuthError } from '../infra/errors.js';

export const DEFAULT_WS_TICKET_TTL_MS = 30_000;

export function verifyBearerApiKey(
  authorizationHeader: string | undefined,
  expectedApiKey: string,
): boolean {
  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authorizationHeader.slice('Bearer '.length).trim();
  if (provided.length === 0 || expectedApiKey.length === 0) {
    return false;
  }
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expectedApiKey, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

export function requireApiKeyAuth(
  authorizationHeader: string | undefined,
  expectedApiKey: string,
): void {
  if (!verifyBearerApiKey(authorizationHeader, expectedApiKey)) {
    throw new AuthError('Invalid or missing API key');
  }
}

interface WsTicketEntry {
  readonly campaignId: string;
  readonly expiresAtMs: number;
}

export interface IssuedWsTicket {
  readonly ticket: string;
  readonly expiresAt: string;
}

export interface WsTicketStoreOptions {
  readonly clock: Clock;
  readonly ttlMs?: number;
}

export class WsTicketStore {
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly tickets = new Map<string, WsTicketEntry>();

  public constructor(options: WsTicketStoreOptions) {
    this.clock = options.clock;
    this.ttlMs = options.ttlMs ?? DEFAULT_WS_TICKET_TTL_MS;
  }

  public issue(campaignId: string): IssuedWsTicket {
    this.pruneExpired();
    const ticket = randomBytes(32).toString('hex');
    const expiresAtMs = this.clock.nowMs() + this.ttlMs;
    this.tickets.set(ticket, { campaignId, expiresAtMs });
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  public redeem(ticket: string, campaignId: string): boolean {
    const entry = this.tickets.get(ticket);
    if (!entry) {
      return false;
    }
    this.tickets.delete(ticket);
    if (entry.campaignId !== campaignId) {
      return false;
    }
    return entry.expiresAtMs > this.clock.nowMs();
  }

  private pruneExpired(): void {
    const nowMs = this.clock.nowMs();
    for (const [key, entry] of this.tickets.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.tickets.delete(key);
      }
    }
  }
}
