import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import {
  LockConflictError,
  PolicyBlockedError,
  SwarmApiError,
  SwarmClient,
} from '../index.js';

interface RecordedRequest {
  method: string;
  url: string;
  auth: string | undefined;
  body: unknown;
}

describe('SwarmClient & SwarmHandle', () => {
  let baseUrl = '';
  let server: ReturnType<typeof createServer>;
  let wss: WebSocketServer;
  const recorded: RecordedRequest[] = [];
  let activeWs: WsSocket | null = null;
  let nextStatus = 200;
  let nextBody: unknown = {};

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body: unknown = raw.length > 0 ? JSON.parse(raw) : undefined;
        recorded.push({
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          auth: req.headers.authorization,
          body,
        });

        if (req.url === '/v1/swarms' && req.method === 'POST' && nextStatus === 200) {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              campaign_id: 'cmp_1',
              status: 'ACTIVE',
              spec: {
                campaign_id: 'cmp_1',
                plugin_id: 'dental',
                goal: 'Book cleaning',
                targets: [{ id: 'call_1', name: 'Clinic A', phone: '+14155550100' }],
                hard_constraints: [],
                soft_preferences: [],
                ranking_rules: [],
                hitl_policy: {
                  ring_timeout_ms: 14000,
                  escalate_on_missing_facts: true,
                  escalate_on_commit_confirmation: false,
                },
                verified_user_facts: {},
                stt_hints: [],
                max_concurrency: 2,
              },
            }),
          );
          return;
        }

        if (req.url === '/v1/swarms/cmp_1/ws-ticket' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ticket: 'tkt_123',
              expires_at: '2026-12-02T12:05:00.000Z',
            }),
          );
          return;
        }

        res.writeHead(nextStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(nextBody));
      });
    });

    wss = new WebSocketServer({ server, path: '/v1/swarms/cmp_1/events' });
    wss.on('connection', (ws, req) => {
      if (!req.url?.includes('ticket=tkt_123')) {
        ws.close(1008, 'Invalid ticket');
        return;
      }
      activeWs = ws;
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr !== null && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('creates a swarm with bearer auth and Zod-validates response', async () => {
    nextStatus = 200;
    const client = new SwarmClient({ baseUrl, apiKey: 'sk-test-key' });
    const created = await client.createSwarm({
      plugin_id: 'dental',
      goal: 'Book cleaning',
      targets: [{ id: 'call_1', name: 'Clinic A', phone: '+14155550100' }],
    });

    expect(created.campaign_id).toBe('cmp_1');
    expect(created.status).toBe('ACTIVE');
    const last = recorded.at(-1);
    expect(last?.auth).toBe('Bearer sk-test-key');
  });

  it('injects facts, takes over a call, and cancels a swarm', async () => {
    nextStatus = 200;
    nextBody = {
      campaign_id: 'cmp_1',
      blackboard_version: 2,
      verified_user_facts: { insurance: 'Delta' },
    };
    const client = new SwarmClient({ baseUrl, apiKey: 'sk-test-key' });
    const injected = await client.injectFacts('cmp_1', {
      facts: { insurance: 'Delta' },
      source: 'USER_UI',
    });
    expect(injected.blackboard_version).toBe(2);

    nextBody = { ok: true };
    await client.takeoverCall('cmp_1', 'call_1', {
      user_endpoint: '+14155550199',
      conference_sid: 'CF123',
      ai_participant_call_sid: 'CA456',
    });
    await client.cancelSwarm('cmp_1');
    expect(recorded.at(-2)?.url).toBe('/v1/swarms/cmp_1/calls/call_1/takeover');
    expect(recorded.at(-2)?.body).toEqual({
      user_endpoint: '+14155550199',
      conference_sid: 'CF123',
      ai_participant_call_sid: 'CA456',
    });
    expect(recorded.at(-1)?.url).toBe('/v1/swarms/cmp_1/cancel');
  });

  it('maps 422, 409, and 401 responses to typed errors', async () => {
    const client = new SwarmClient({ baseUrl, apiKey: 'sk-test-key' });

    nextStatus = 422;
    nextBody = { code: 'POLICY_BLOCKED', message: 'Blocked by policy' };
    await expect(client.getSwarm('cmp_1')).rejects.toBeInstanceOf(PolicyBlockedError);

    nextStatus = 400;
    nextBody = {
      error: {
        code: 'POLICY_VIOLATION',
        message: 'Disallowed goal',
        details: { field: 'goal' },
      },
    };
    await expect(client.getSwarm('cmp_1')).rejects.toThrow(
      new PolicyBlockedError('Disallowed goal', 400, nextBody),
    );

    nextStatus = 409;
    nextBody = { code: 'LOCK_CONFLICT', message: 'Lock conflict' };
    await expect(client.getSwarm('cmp_1')).rejects.toBeInstanceOf(LockConflictError);

    nextStatus = 401;
    nextBody = { code: 'UNAUTHORIZED', message: 'Bad key' };
    await expect(client.getSwarm('cmp_1')).rejects.toBeInstanceOf(SwarmApiError);
  });

  it('subscribes via ws-ticket and emits typed events including close', async () => {
    const client = new SwarmClient({ baseUrl, apiKey: 'sk-test-key' });
    const handle = client.subscribe('cmp_1');

    const events: string[] = [];
    let hitlKeys: string[] = [];
    let completedReason = '';
    let errorCount = 0;
    let closeCount = 0;

    handle
      .on('event', (ev) => events.push(ev.type))
      .on('hitl_required', (ev) => {
        hitlKeys = ev.missing_fact_keys;
      })
      .on('completed', (ev) => {
        completedReason = ev.reason;
      })
      .on('error', () => {
        errorCount += 1;
      })
      .on('close', () => {
        closeCount += 1;
      });

    await handle.connect();
    expect(activeWs).not.toBeNull();

    activeWs?.send(
      JSON.stringify({
        type: 'HITL_ESCALATED',
        campaign_id: 'cmp_1',
        target_call_id: 'call_1',
        missing_fact_keys: ['dob'],
        fact_key_hash: 'hash_1',
        occurred_at: '2026-12-02T12:00:00.000Z',
      }),
    );

    activeWs?.send(
      JSON.stringify({
        type: 'CAMPAIGN_COMPLETED',
        campaign_id: 'cmp_1',
        status: 'BOOKED',
        winning_call_id: 'call_1',
        reason: 'Booked slot',
        occurred_at: '2026-12-02T12:01:00.000Z',
      }),
    );

    activeWs?.send(JSON.stringify({ type: 'UNKNOWN_EVENT' }));

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(events).toEqual(['HITL_ESCALATED', 'CAMPAIGN_COMPLETED']);
    expect(hitlKeys).toEqual(['dob']);
    expect(completedReason).toBe('Booked slot');
    expect(errorCount).toBe(1);

    handle.close();
    await vi.waitFor(() => {
      expect(closeCount).toBe(1);
    });
  });

  it('clears socket on pre-open error so connect can be retried', async () => {
    let attempt = 0;
    const client = new SwarmClient({
      baseUrl,
      apiKey: 'sk-test-key',
      webSocketFactory: (url: string) => {
        attempt += 1;
        if (attempt === 1) {
          return new WebSocket('ws://127.0.0.1:1/unreachable');
        }
        return new WebSocket(url);
      },
    });

    const handle = client.subscribe('cmp_1');
    await expect(handle.connect()).rejects.toThrow('WebSocket error on campaign cmp_1');
    await expect(handle.connect()).resolves.toBeUndefined();
    handle.close();
  });

  it('sends generated and caller-provided Idempotency-Key headers on mutations', async () => {
    const seenKeys: string[] = [];
    const seenBodies: unknown[] = [];

    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      const key = headers.get('Idempotency-Key');
      if (key !== null) {
        seenKeys.push(key);
      }
      if (typeof init?.body === 'string') {
        seenBodies.push(JSON.parse(init.body));
      }
      return new Response(
        JSON.stringify({
          campaign_id: 'cmp_1',
          status: 'ACTIVE',
          spec: {
            campaign_id: 'cmp_1',
            plugin_id: 'appointment_booking',
            goal: 'Book haircut',
            targets: [{ id: 't1', name: 'Salon', phone: '+15551112222' }],
            hitl_policy: {
              mode: 'CALL_OR_SMS',
              user_phone: '+15559998888',
              ring_timeout_sec: 14,
              allow_proactive_sms: true,
            },
            max_concurrency: 5,
            stt_hints: [],
            fan_in_mode: 'FIRST_MATCH',
            commit_authority: 'AUTO_COMMIT',
            fan_in_barrier_sec: 20,
            hard_constraints: [],
            soft_preferences: [],
            ranking_rules: [],
            verified_user_facts: {},
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new SwarmClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk-test-key',
      fetchFn: mockFetch,
    });

    await client.createSwarm({
      plugin_id: 'appointment_booking',
      goal: 'Book haircut',
      targets: [{ id: 't1', name: 'Salon', phone: '+15551112222' }],
    });
    expect(seenKeys[0]).toMatch(/^[0-9a-f-]{36}$/i);

    await client.createSwarm(
      {
        plugin_id: 'appointment_booking',
        goal: 'Book haircut',
        targets: [{ id: 't1', name: 'Salon', phone: '+15551112222' }],
      },
      { idempotencyKey: 'caller-retry-key-1' },
    );
    expect(seenKeys[1]).toBe('caller-retry-key-1');

    await client.takeoverCall('cmp_1', 't1', {
      conference_sid: 'CF123',
      idempotencyKey: 'caller-takeover-key-1',
    });
    expect(seenKeys[2]).toBe('caller-takeover-key-1');
    expect(seenBodies[2]).toEqual({ conference_sid: 'CF123' });
  });
});
