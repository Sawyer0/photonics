import { describe, expect, it, vi } from 'vitest';
import type { CallerIdRouteRow, RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { FakeClock } from '../../src/infra/clock.js';
import { InboundRouter } from '../../src/modules/channel-router/inbound-router.js';
import { SmsFactParser } from '../../src/modules/channel-router/sms-fact-parser.js';
import { WebhookIngestor } from '../../src/modules/channel-router/webhook-ingestor.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import {
  createBlackboard,
  createFakeDb,
  createIdempotencyRepo,
  createMockLogger,
} from '../harness/channel-router-test-harness.js';

describe('InboundRouter', () => {
  it('routes inbound calls and parses SMS replies', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const route: CallerIdRouteRow = {
      twilio_number: '+15559990000',
      remote_endpoint: '+15551112222',
      route_kind: 'voice',
      campaign_id: 'cmp_1',
      target_call_id: 'call_1',
      expires_at: '2026-12-02T13:00:00.000Z',
      created_at: '2026-12-02T11:50:00.000Z',
    };
    const routingRepo = {
      findActiveRoute: vi.fn().mockResolvedValue(route),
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
    const smsFactParser = new SmsFactParser({ logger });
    const router = new InboundRouter({
      db: createFakeDb(),
      clock,
      routingRepo,
      coordinator,
      webhookIngestor,
      smsFactParser,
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
    expect(smsResult.facts).toEqual({ vehicle_vin: '1HGCM82633A004352' });
    expect(reportFact).toHaveBeenCalledTimes(1);
    expect(getCallCheckpoint).toHaveBeenCalledWith('call_1');
  });
});
