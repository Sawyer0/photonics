import { describe, expect, it } from 'vitest';
import type { HandoffPayload } from '../../src/modules/hitl-escalator/handoff-payload.js';
import {
  buildStudioHandoffRedirect,
} from '../../src/modules/hitl-escalator/studio-handoff-twiml.js';

function payload(overrides: Partial<HandoffPayload> = {}): HandoffPayload {
  return {
    handoffId: 'ho_test',
    campaignId: 'camp_1',
    targetCallId: 'call_1',
    loadId: '1042',
    loadStatus: 'RED',
    milestone: 'IN_TRANSIT',
    escalationReason: 'Driver reported breakdown',
    summary: 'Load 1042 is RED: Driver reported breakdown',
    mode: 'studio',
    dispatcherEndpointKind: 'phone',
    dispatcherSipDomain: null,
    ...overrides,
  };
}

describe('buildStudioHandoffRedirect', () => {
  it('passes the endpoint kind and the dialed endpoint to the flow', () => {
    const twiml = buildStudioHandoffRedirect({
      accountSid: 'AC_test',
      flowSid: 'FW_test',
      payload: payload(),
      dispatcherEndpoint: '+15550009999',
    });

    expect(twiml).toContain('dispatcher_endpoint_kind=phone');
    expect(twiml).toContain('dispatcher_endpoint=%2B15550009999');
    expect(twiml).not.toContain('dispatcher_sip_domain');
    expect(twiml).toContain('&amp;');
    expect(twiml).toContain(
      'https://webhooks.twilio.com/v1/Accounts/AC_test/Flows/FW_test?',
    );
  });

  it('adds the configured SIP domain for a SIP dispatcher', () => {
    const twiml = buildStudioHandoffRedirect({
      accountSid: 'AC_test',
      flowSid: 'FW_test',
      payload: payload({
        dispatcherEndpointKind: 'sip',
        dispatcherSipDomain: 'sip:pbx.example.com',
      }),
      dispatcherEndpoint: 'sip:dispatcher@pbx.example.com',
    });

    expect(twiml).toContain('dispatcher_endpoint_kind=sip');
    expect(twiml).toContain('dispatcher_sip_domain=sip%3Apbx.example.com');
    expect(twiml).toContain(
      'dispatcher_endpoint=sip%3Adispatcher%40pbx.example.com',
    );
  });
});
