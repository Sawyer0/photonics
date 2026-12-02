import type { CoordinatorEvent } from "@swarm-voice/contracts";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { describe, expect, it } from "vitest";
import { WsTicketStore } from "../../src/api/auth.js";
import { registerSwarmEventsWs } from "../../src/api/ws/swarm-events.ws.js";
import { FakeClock } from "../../src/infra/clock.js";
import {
  RedisEventBackplane,
  type RedisPubSubClient,
} from "../../src/infra/pubsub/event-backplane.js";
import { EventBus } from "../../src/modules/coordinator/event-bus.js";

function createInMemoryRedisPair(): {
  nodeAPub: RedisPubSubClient;
  nodeASub: RedisPubSubClient;
  nodeBPub: RedisPubSubClient;
  nodeBSub: RedisPubSubClient;
} {
  const channels = new Map<string, Set<(message: string, channel: string) => void>>();

  const makeClient = (): RedisPubSubClient => ({
    publish: async (channel: string, message: string): Promise<number> => {
      const subs = channels.get(channel);
      if (subs === undefined) {
        return 0;
      }
      for (const fn of subs) {
        fn(message, channel);
      }
      return subs.size;
    },
    subscribe: async (
      channel: string,
      listener: (message: string, channel: string) => void,
    ): Promise<void> => {
      let subs = channels.get(channel);
      if (subs === undefined) {
        subs = new Set();
        channels.set(channel, subs);
      }
      subs.add(listener);
    },
    unsubscribe: async (channel: string): Promise<void> => {
      channels.delete(channel);
    },
    quit: async (): Promise<void> => {},
  });

  return {
    nodeAPub: makeClient(),
    nodeASub: makeClient(),
    nodeBPub: makeClient(),
    nodeBSub: makeClient(),
  };
}

describe("WebSocket Redis Pub/Sub fan-out and reconnect replay", () => {
  it("delivers events across nodes via RedisEventBackplane", async () => {
    const redis = createInMemoryRedisPair();
    const backplaneA = new RedisEventBackplane({
      publisher: redis.nodeAPub,
      subscriber: redis.nodeASub,
    });
    const backplaneB = new RedisEventBackplane({
      publisher: redis.nodeBPub,
      subscriber: redis.nodeBSub,
    });

    const busA = new EventBus();
    busA.setBackplane(backplaneA);
    const busB = new EventBus();
    busB.setBackplane(backplaneB);

    const receivedOnB: CoordinatorEvent[] = [];
    const unsubscribe = busB.subscribe("camp-ws-1", (event) => {
      receivedOnB.push(event);
    });

    const event: CoordinatorEvent = {
      type: "HITL_RING_STARTED",
      campaign_id: "camp-ws-1",
      escalation_id: "esc-1",
      expires_at: "2026-12-02T12:01:00.000Z",
      occurred_at: "2026-12-02T12:00:00.000Z",
    };

    busA.publish(event);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(receivedOnB).toHaveLength(1);
    expect(receivedOnB[0]?.type).toBe("HITL_RING_STARTED");

    unsubscribe();
    await backplaneA.close();
    await backplaneB.close();
  });

  it("replays missed events from authoritative store on WebSocket reconnect", async () => {
    const app = Fastify();
    await app.register(websocket);
    const clock = new FakeClock("2026-12-02T12:00:00.000Z");
    const wsTicketStore = new WsTicketStore({ clock });
    const eventBus = new EventBus();

    const missedEvent: CoordinatorEvent = {
      type: "LOCK_GRANTED",
      campaign_id: "camp-ws-2",
      target_call_id: "call-1",
      lease_token: "lease-2",
      lock_expires_at: "2026-12-02T12:01:00.000Z",
      blackboard_version: 2,
      occurred_at: "2026-12-02T12:00:05.000Z",
    };

    registerSwarmEventsWs(app, {
      swarmApiKey: "test-key",
      wsTicketStore,
      eventBus,
      replayEvents: async (_campaignId, afterSeq) => {
        return afterSeq === 1 ? [missedEvent] : [];
      },
    });

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsUrl = address.replace("http://", "ws://") + "/v1/swarms/camp-ws-2/events?after_seq=1";
    const client = new WebSocket(wsUrl, ["bearer.test-key"]);

    const received = await new Promise<string>((resolve, reject) => {
      client.addEventListener("message", (event) => resolve(String(event.data)));
      client.addEventListener("error", (err) => reject(err));
    });

    const parsed: unknown = JSON.parse(received);
    expect(parsed).toMatchObject({
      type: "LOCK_GRANTED",
      campaign_id: "camp-ws-2",
      lease_token: "lease-2",
    });

    client.close();
    await app.close();
  });
});
