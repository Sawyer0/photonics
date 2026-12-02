import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import {
  createHitlService,
  createInMemoryHitlDeps,
  createMockCoordinator,
  createMockTwilio,
} from '../harness/hitl-escalator-harness.js';

describe('HitlEscalatorService timeout', () => {
  it('enforces the active-dial mutex and sends one coalesced SMS on 14s timeout', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    await service.escalate({
      campaignId: 'camp_2',
      targetCallId: 'call_a',
      conferenceSid: 'CF_A',
      businessCallSid: 'CA_A',
      missingFactKeys: ['vehicle_vin'],
      questionForUser: 'What is your vehicle VIN?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    const second = await service.escalate({
      campaignId: 'camp_2',
      targetCallId: 'call_b',
      conferenceSid: 'CF_B',
      businessCallSid: 'CA_B',
      missingFactKeys: ['vin_number'],
      questionForUser: 'What is your VIN number?',
      userPhone: '+15559990000',
      allowHoldAndCallUser: true,
    });

    expect(second.status).toBe('COALESCED_TO_ACTIVE_DIAL');
    expect(twilio.calls.dialUserHitl).toBe(1);
    expect(await service.getQueuedQuestions('camp_2')).toEqual([
      'What is your vehicle VIN?',
      'What is your VIN number?',
    ]);

    clock.advanceByMs(13_999);
    expect(await service.checkRingTimeout('camp_2')).toBe(false);

    clock.advanceByMs(1);
    expect(await service.checkRingTimeout('camp_2')).toBe(true);

    expect(twilio.calls.cancelCall).toEqual(['CA_USER_1']);
    expect(twilio.calls.hold.slice(-2)).toEqual([
      { conferenceSid: 'CF_A', callSid: 'CA_A', hold: false },
      { conferenceSid: 'CF_B', callSid: 'CA_B', hold: false },
    ]);
    expect(coordinator.checkpoints).toHaveLength(2);
    expect(twilio.calls.sendSms).toHaveLength(1);
    expect(twilio.calls.sendSms[0]?.body).toContain('What is your vehicle VIN?');
    expect(twilio.calls.sendSms[0]?.body).toContain('What is your VIN number?');
  });
});
