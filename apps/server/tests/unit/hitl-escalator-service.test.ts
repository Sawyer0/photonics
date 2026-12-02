import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import {
  createHitlService,
  createInMemoryHitlDeps,
  createMockCoordinator,
  createMockTwilio,
} from '../harness/hitl-escalator-harness.js';

describe('HitlEscalatorService', () => {
  it('coalesces identical-key escalations and unholds both legs on answer', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    const first = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_1',
      conferenceSid: 'CF_1',
      businessCallSid: 'CA_1',
      missingFactKeys: ['deposit_approved'],
      questionForUser: 'Approve $500 deposit?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    const second = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_2',
      conferenceSid: 'CF_2',
      businessCallSid: 'CA_2',
      missingFactKeys: ['DEPOSIT_APPROVED'],
      questionForUser: 'Approve $500 deposit?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    expect(first.dialInitiated).toBe(true);
    expect(second.dialInitiated).toBe(false);
    expect(second.coalesced).toBe(true);
    expect(second.escalationId).toBe(first.escalationId);
    expect(twilio.calls.dialUserHitl).toBe(1);
    expect(twilio.calls.hold).toEqual([
      { conferenceSid: 'CF_1', callSid: 'CA_1', hold: true },
      { conferenceSid: 'CF_2', callSid: 'CA_2', hold: true },
    ]);

    await service.handleUserAnswered('camp_1', { deposit_approved: true });
    expect(coordinator.appliedFacts).toEqual([
      { campaignId: 'camp_1', facts: { deposit_approved: true } },
    ]);
    expect(twilio.calls.cancelCall).toEqual(['CA_USER_1']);
    expect(twilio.calls.hold.slice(-2)).toEqual([
      { conferenceSid: 'CF_1', callSid: 'CA_1', hold: false },
      { conferenceSid: 'CF_2', callSid: 'CA_2', hold: false },
    ]);
  });

  it('skips voice dial and SMS when user_phone is null', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    const result = await service.escalate({
      campaignId: 'camp_3',
      targetCallId: 'call_3',
      conferenceSid: 'CF_3',
      businessCallSid: 'CA_3',
      missingFactKeys: ['insurance_id'],
      questionForUser: 'What is your insurance ID?',
      userPhone: null,
      allowHoldAndCallUser: true,
    });

    expect(result.status).toBe('AWAITING_USER_INFO');
    expect(result.dialInitiated).toBe(false);
    expect(twilio.calls.dialUserHitl).toBe(0);
    expect(twilio.calls.sendSms).toHaveLength(0);
    expect(twilio.calls.hold).toHaveLength(0);
    expect(coordinator.events.some((event) => event.type === 'HITL_ESCALATED')).toBe(true);
    expect(coordinator.checkpoints).toHaveLength(1);
  });
});
