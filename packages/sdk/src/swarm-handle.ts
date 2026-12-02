import {
  CoordinatorEventSchema,
  WsTicketResponseSchema,
  type CoordinatorEvent,
} from '@swarm-voice/contracts';
import { SwarmApiError } from './errors.js';

export interface SwarmHandleEventMap {
  hitl_required: Extract<CoordinatorEvent, { type: 'HITL_ESCALATED' }>;
  completed: Extract<CoordinatorEvent, { type: 'CAMPAIGN_COMPLETED' }>;
  event: CoordinatorEvent;
  error: Error;
  close: undefined;
}

export type SwarmEventName = keyof SwarmHandleEventMap;
export type SwarmEventListener<K extends SwarmEventName> = (
  payload: SwarmHandleEventMap[K],
) => void;

export interface SwarmHandleOptions {
  campaignId: string;
  baseUrl: string;
  apiKey: string;
  fetchFn?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocket;
}

export class SwarmHandle {
  readonly campaignId: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly webSocketFactory: (url: string) => WebSocket;
  private socket: WebSocket | null = null;
  private readonly listeners: {
    [K in SwarmEventName]: Set<SwarmEventListener<K>>;
  } = {
    hitl_required: new Set(),
    completed: new Set(),
    event: new Set(),
    error: new Set(),
    close: new Set(),
  };

  constructor(options: SwarmHandleOptions) {
    this.campaignId = options.campaignId;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.webSocketFactory = options.webSocketFactory ?? ((url: string) => new WebSocket(url));
  }

  on<K extends SwarmEventName>(event: K, listener: SwarmEventListener<K>): this {
    this.listeners[event].add(listener);
    return this;
  }

  off<K extends SwarmEventName>(event: K, listener: SwarmEventListener<K>): this {
    this.listeners[event].delete(listener);
    return this;
  }

  async connect(): Promise<void> {
    if (this.socket !== null) {
      return;
    }

    const encodedId = encodeURIComponent(this.campaignId);
    const ticketUrl = `${this.baseUrl}/v1/swarms/${encodedId}/ws-ticket`;
    const response = await this.fetchFn(ticketUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      throw new SwarmApiError(
        `Failed to mint WS ticket: ${response.status}`,
        response.status,
        'WS_TICKET_FAILED',
        bodyText,
      );
    }

    const parsedTicket = WsTicketResponseSchema.parse(await response.json());
    const wsBase = this.baseUrl
      .replace(/^http:\/\//i, 'ws://')
      .replace(/^https:\/\//i, 'wss://');
    const encodedTicket = encodeURIComponent(parsedTicket.ticket);
    const wsUrl = `${wsBase}/v1/swarms/${encodedId}/events?ticket=${encodedTicket}`;

    await new Promise<void>((resolve, reject) => {
      const ws = this.webSocketFactory(wsUrl);
      this.socket = ws;
      let settled = false;

      ws.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener('error', () => {
        const err = new Error(`WebSocket error on campaign ${this.campaignId}`);
        if (!settled) {
          settled = true;
          if (this.socket === ws) {
            this.socket = null;
          }
          reject(err);
          return;
        }
        this.emit('error', err);
      });

      ws.addEventListener('message', (msgEvent: MessageEvent) => {
        this.handleMessage(msgEvent.data);
      });

      ws.addEventListener('close', () => {
        if (this.socket === ws) {
          this.socket = null;
        }
        this.emit('close', undefined);
      });
    });
  }

  close(): void {
    if (this.socket !== null) {
      this.socket.close();
      this.socket = null;
    }
  }

  private handleMessage(rawData: unknown): void {
    try {
      const text = typeof rawData === 'string' ? rawData : String(rawData);
      const json: unknown = JSON.parse(text);
      const parsed = CoordinatorEventSchema.safeParse(json);
      if (!parsed.success) {
        this.emit('error', new Error(`Invalid coordinator event: ${parsed.error.message}`));
        return;
      }

      const event = parsed.data;
      this.emit('event', event);

      if (event.type === 'HITL_ESCALATED') {
        this.emit('hitl_required', event);
      } else if (event.type === 'CAMPAIGN_COMPLETED') {
        this.emit('completed', event);
      }
    } catch (err: unknown) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
    }
  }

  private emit<K extends SwarmEventName>(event: K, payload: SwarmHandleEventMap[K]): void {
    for (const listener of this.listeners[event]) {
      listener(payload);
    }
  }
}
