import { describe, expect, it, vi } from 'vitest';
import type {
  CallerIdRouteRow,
  RoutingRepo,
} from '../../src/infra/db/repositories/routing.repo.js';
import { FakeClock } from '../../src/infra/clock.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import {
  createBlackboard,
  createFakeDb,
  createIdempotencyRepo,
  createMockLogger,
} from '../harness/channel-router-test-harness.js';

describe('InboundRouter', () => {
  it('routes inbound calls and refuses SMS fact replies', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const route: CallerIdRouteRow = {
      twilio_number: '+15559990000',
      remote_endpoint: '+15551112222',
      route_role: 'COUNTERPARTY',
      route_kind: 'voice',
      campaign_id: 'cmp_1',
      target_call_id: 'call_1',
      expires_at: '2026-12-02T13:00:00.000Z',
      created_at: '2026-12-02T11:50:00.000Z',
    };
    const routingRepo = {
      findActiveRoute: vi.fn().mockResolvedValue(route),
      findActiveRoutes: vi.fn().mockResolvedValue([route]),
    } as unknown as RoutingRepo;
    const getBlackboard = vi
      .fn()
      .mockResolvedValueOnce(createBlackboard('ACTIVE'))
      .mockResolvedValueOnce(createBlackboard('BOOKED'))
      .mockResolvedValueOnce(createBlackboard('ACTIVE'));
    const reportFact = vi.fn().mockResolvedValue(createBlackboard('ACTIVE'));
    const applyVerifiedUserFacts = vi.fn().mockResolvedValue(undefined);
    const getCallCheckpoint = vi.fn().mockResolvedValue({
      missing_fact_keys: ['vehicle_vin'],
    });
    const coordinator = {
      getBlackboard,
      getCallCheckpoint,
      reportFact,
      applyVerifiedUserFacts,
    } as unknown as SwarmCoordinator;
    const logger = createMockLogger();
    const webhookIngestor = new WebhookIngestor({
      db: createFakeDb(),
      clock,
      idempotencyRepo: createIdempotencyRepo(),
      coordinator,
      logger,
    });
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor,
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      nearMissSmsApprovalEnabled: false,
      logger,
    });

    const activeCall = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(activeCall.routed).toBe(true);
    expect(activeCall.twiml).toContain('<ConversationRelay');

    const bookedCall = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(bookedCall.routed).toBe(false);
    expect(bookedCall.twiml).toContain('<Hangup/>');

    const smsResult = await router.routeInboundSms({
      MessageSid: 'SM_99',
      From: '+15551112222',
      To: '+15559990000',
      Body: 'vehicle_vin: 1HGCM82633A004352',
    });
    expect(smsResult.routed).toBe(true);
    expect(smsResult.facts).toEqual({});
    expect(reportFact).not.toHaveBeenCalled();
    expect(applyVerifiedUserFacts).not.toHaveBeenCalled();
  });

  it('prefers an open USER_HITL route over a counterparty route', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const baseRoute = {
      twilio_number: '+15559990000',
      remote_endpoint: '+15551112222',
      route_kind: 'voice' as const,
      campaign_id: 'cmp_1',
      target_call_id: 'call_1',
      expires_at: '2026-12-02T13:00:00.000Z',
      created_at: '2026-12-02T11:50:00.000Z',
    };
    const routes: CallerIdRouteRow[] = [
      { ...baseRoute, route_role: 'USER_HITL' },
      { ...baseRoute, route_role: 'COUNTERPARTY', target_call_id: 'call_2' },
    ];
    const routingRepo = {
      findActiveRoutes: vi.fn().mockResolvedValue(routes),
    } as unknown as RoutingRepo;
    const coordinator = {
      getBlackboard: vi.fn().mockResolvedValue(createBlackboard('ACTIVE')),
    } as unknown as SwarmCoordinator;
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor: new WebhookIngestor({
        db: createFakeDb(),
        clock,
        idempotencyRepo: createIdempotencyRepo(),
        coordinator,
        logger: createMockLogger(),
      }),
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      nearMissSmsApprovalEnabled: false,
      logger: createMockLogger(),
    });

    const result = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(result.routed).toBe(true);
    expect(result.actorMode).toBe('USER_HITL');
    expect(result.targetCallId).toBe('call_1');
    expect(result.twiml).toContain('name="actorMode" value="USER_HITL"');
  });

  it('falls back to triage with caller context when no route matches', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const routingRepo = {
      findActiveRoutes: vi.fn().mockResolvedValue([]),
    } as unknown as RoutingRepo;
    const coordinator = {} as unknown as SwarmCoordinator;
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor: new WebhookIngestor({
        db: createFakeDb(),
        clock,
        idempotencyRepo: createIdempotencyRepo(),
        coordinator,
        logger: createMockLogger(),
      }),
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      nearMissSmsApprovalEnabled: false,
      logger: createMockLogger(),
    });

    const result = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(result.routed).toBe(true);
    expect(result.actorMode).toBe('INBOUND_TRIAGE');
    expect(result.twiml).toContain('name="callerNumber" value="+15551112222"');
    expect(result.twiml).toContain('name="twilioNumber" value="+15559990000"');
  });

  it('emits Media Streams triage TwiML for an unrouted call when configured', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const routingRepo = {
      findActiveRoutes: vi.fn().mockResolvedValue([]),
    } as unknown as RoutingRepo;
    const coordinator = {} as unknown as SwarmCoordinator;
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor: new WebhookIngestor({
        db: createFakeDb(),
        clock,
        idempotencyRepo: createIdempotencyRepo(),
        coordinator,
        logger: createMockLogger(),
      }),
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      mediaStreamsEnabled: true,
      mediaStreamsWsUrl: 'wss://example.com/ws/media',
      nearMissSmsApprovalEnabled: false,
      logger: createMockLogger(),
    });

    const result = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(result.actorMode).toBe('INBOUND_TRIAGE');
    expect(result.twiml).toContain('<Stream url="wss://example.com/ws/media"');
    expect(result.twiml).toContain('name="actorMode" value="INBOUND_TRIAGE"');
    expect(result.twiml).toContain('name="callerNumber" value="+15551112222"');
  });

  it('keeps ConversationRelay triage TwiML when Media Streams is not configured', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const routingRepo = {
      findActiveRoutes: vi.fn().mockResolvedValue([]),
    } as unknown as RoutingRepo;
    const coordinator = {} as unknown as SwarmCoordinator;
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor: new WebhookIngestor({
        db: createFakeDb(),
        clock,
        idempotencyRepo: createIdempotencyRepo(),
        coordinator,
        logger: createMockLogger(),
      }),
      conversationRelayWsUrl: 'wss://example.com/ws/relay',
      mediaStreamsEnabled: false,
      mediaStreamsWsUrl: 'wss://example.com/ws/media',
      nearMissSmsApprovalEnabled: false,
      logger: createMockLogger(),
    });

    const result = await router.routeInboundCall({
      fromNumber: '+15551112222',
      toNumber: '+15559990000',
    });
    expect(result.twiml).toContain('<ConversationRelay');
    expect(result.twiml).not.toContain('<Stream');
  });
});
