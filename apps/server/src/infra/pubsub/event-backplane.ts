import { CoordinatorEventSchema, type CoordinatorEvent } from "@swarm-voice/contracts";

export interface EventBackplane {
  publish(campaignId: string, event: CoordinatorEvent): Promise<void>;
  subscribe(campaignId: string, listener: (event: CoordinatorEvent) => void): () => void;
  close(): Promise<void>;
}

export interface RedisPubSubClient {
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, listener: (message: string, channel: string) => void): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  quit(): Promise<void>;
}

export class RedisEventBackplane implements EventBackplane {
  private readonly publisher: RedisPubSubClient;
  private readonly subscriber: RedisPubSubClient;
  private readonly channelPrefix: string;
  private readonly listeners = new Map<string, Set<(event: CoordinatorEvent) => void>>();

  public constructor(options: {
    readonly publisher: RedisPubSubClient;
    readonly subscriber: RedisPubSubClient;
    readonly channelPrefix?: string;
  }) {
    this.publisher = options.publisher;
    this.subscriber = options.subscriber;
    this.channelPrefix = options.channelPrefix ?? "swarm:events:";
  }

  public async publish(campaignId: string, event: CoordinatorEvent): Promise<void> {
    const channel = `${this.channelPrefix}${campaignId}`;
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  public subscribe(campaignId: string, listener: (event: CoordinatorEvent) => void): () => void {
    const channel = `${this.channelPrefix}${campaignId}`;
    let set = this.listeners.get(campaignId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(campaignId, set);
      void this.subscriber.subscribe(channel, (message) => {
        const parsed = CoordinatorEventSchema.safeParse(JSON.parse(message));
        if (parsed.success) {
          const current = this.listeners.get(campaignId);
          if (current !== undefined) {
            for (const fn of current) {
              fn(parsed.data);
            }
          }
        }
      });
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(campaignId);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(campaignId);
        void this.subscriber.unsubscribe(channel);
      }
    };
  }

  public async close(): Promise<void> {
    this.listeners.clear();
    await this.publisher.quit();
    await this.subscriber.quit();
  }
}
