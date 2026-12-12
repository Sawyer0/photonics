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
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
    });

    const second = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_2',
      conferenceSid: 'CF_2',
      businessCallSid: 'CA_2',
      missingFactKeys: ['DEPOSIT_APPROVED'],
      questionForUser: 'Approve $500 deposit?',
      userEndpoint: '+15559990000',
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

    // The active dial ended, so coalescing ends too: a new escalation dials.
    const third = await service.escalate({
      campaignId: 'camp_1',
      targetCallId: 'call_3',
      conferenceSid: 'CF_3',
      businessCallSid: 'CA_3',
      missingFactKeys: ['deposit_approved'],
      questionForUser: 'Approve $500 deposit?',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
    });
    expect(third.status).toBe('DIALING_USER');
    expect(twilio.calls.dialUserHitl).toBe(2);
  });

  it('skips voice dial and SMS when the owner endpoint is null', async () => {    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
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
      userEndpoint: null,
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

  it('dials the whisper TwiML and bridges the conference on accept', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    const result = await service.escalate({
      campaignId: 'camp_freight',
      targetCallId: 'call_freight',
      conferenceSid: 'CF_FREIGHT',
      businessCallSid: 'CA_DRIVER',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver reported breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
      warmTransfer: true,
      driverName: 'Driver Mike',
      loadId: '1042',
    });

    expect(result.status).toBe('DIALING_USER');
    expect((await service.getWhisperPayload(result.escalationId))?.loadId).toBe('1042');
    // Warm transfer does not hold the driver before the AI announcement.
    expect(twilio.calls.hold).toEqual([]);

    const conferenceName = await service.acceptWhisper(result.escalationId);
    expect(conferenceName).toBe('CF_FREIGHT');
    expect(twilio.calls.hold).toEqual([
      { conferenceSid: 'CF_FREIGHT', callSid: 'CA_DRIVER', hold: false },
    ]);
    expect(await service.getWhisperPayload(result.escalationId)).toBeUndefined();
  });

  it('recovers the whisper context after a process restart', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const before = createHitlService(clock, dependencies, twilio, coordinator);
    const result = await before.escalate({
      campaignId: 'camp_restart',
      targetCallId: 'call_restart',
      conferenceSid: 'CF_RESTART',
      businessCallSid: 'CA_RESTART',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver reported breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
      warmTransfer: true,
      loadId: '2048',
      smsFallback: false,
    });

    const after = createHitlService(clock, dependencies, twilio, coordinator);
    expect((await after.getWhisperPayload(result.escalationId))?.loadId).toBe('2048');
    expect((await after.getWhisperPayload(result.escalationId))?.smsFallback).toBe(false);
    expect(await after.acceptWhisper(result.escalationId)).toBe('CF_RESTART');
  });

  it('returns BUSY_SMS_FALLBACK when another campaign holds the user phone', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    const first = await service.escalate({
      campaignId: 'camp_a',
      targetCallId: 'call_a',
      conferenceSid: 'CF_A',
      businessCallSid: 'CA_A',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver A breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
    });
    const second = await service.escalate({
      campaignId: 'camp_b',
      targetCallId: 'call_b',
      conferenceSid: 'CF_B',
      businessCallSid: 'CA_B',
      missingFactKeys: ['detention'],
      questionForUser: 'Driver B detention',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
    });

    expect(first.status).toBe('DIALING_USER');
    expect(second.status).toBe('BUSY_SMS_FALLBACK');
    expect(second.dialInitiated).toBe(false);
    expect(twilio.calls.dialUserHitl).toBe(1);
    expect(twilio.calls.sendSms).toHaveLength(1);
  });

  it('alerts the owner by SMS when the broker ring times out', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps({
      userEndpoints: [{ kind: 'phone', address: '+15559990000' }],
      specJson: JSON.stringify({
        campaign_id: 'camp_timeout',
        plugin_id: 'freight-swarm',
        goal: 'Check in',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: {},
        targets: [
          {
            id: 'driver_1',
            name: 'Driver Mike',
            phone: '+15551234567',
            metadata: { load_id: '1042' },
          },
        ],
      }),
    });
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    await service.escalate({
      campaignId: 'camp_timeout',
      targetCallId: 'call_timeout',
      conferenceSid: 'CF_TIMEOUT',
      businessCallSid: 'CA_TIMEOUT',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver reported breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
      warmTransfer: true,
    });

    clock.advanceByMs(14_000);
    const timedOut = await service.checkRingTimeout('camp_timeout');

    expect(timedOut).toBe(true);
    expect(twilio.calls.sendSms).toHaveLength(1);
    expect(twilio.calls.sendSms[0]?.to).toBe('+15559990000');
    expect(twilio.calls.sendSms[0]?.body).toContain('Load 1042');
  });

  it('suppresses the busy-mutex SMS when smsFallback is false', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps();
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    await service.escalate({
      campaignId: 'camp_busy_a',
      targetCallId: 'call_a',
      conferenceSid: 'CF_A',
      businessCallSid: 'CA_A',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver A breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
    });
    const second = await service.escalate({
      campaignId: 'camp_busy_b',
      targetCallId: 'call_b',
      conferenceSid: 'CF_B',
      businessCallSid: 'CA_B',
      missingFactKeys: ['detention'],
      questionForUser: 'Driver B detention',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
      smsFallback: false,
    });

    expect(second.status).toBe('BUSY_SMS_FALLBACK');
    expect(twilio.calls.sendSms).toHaveLength(0);
  });

  it('suppresses the timeout SMS when the campaign disables sms_fallback', async () => {
    const clock = new FakeClock('2026-12-02T12:00:00.000Z');
    const twilio = createMockTwilio();
    const dependencies = createInMemoryHitlDeps({
      userEndpoints: [{ kind: 'phone', address: '+15559990000' }],
      specJson: JSON.stringify({
        campaign_id: 'camp_no_sms',
        plugin_id: 'freight-swarm',
        goal: 'Check in',
        hard_constraints: [],
        ranking_rules: [],
        hitl_policy: { sms_fallback: false },
        targets: [
          { id: 'driver_1', name: 'Driver Mike', phone: '+15551234567' },
        ],
      }),
    });
    const coordinator = createMockCoordinator();
    const service = createHitlService(clock, dependencies, twilio, coordinator);

    await service.escalate({
      campaignId: 'camp_no_sms',
      targetCallId: 'call_no_sms',
      conferenceSid: 'CF_NO_SMS',
      businessCallSid: 'CA_NO_SMS',
      missingFactKeys: ['breakdown'],
      questionForUser: 'Driver reported breakdown',
      userEndpoint: '+15559990000',
      allowHoldAndCallUser: true,
      warmTransfer: true,
    });

    clock.advanceByMs(14_000);
    await service.checkRingTimeout('camp_no_sms');

    expect(twilio.calls.sendSms).toHaveLength(0);
  });
});
