import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/infra/logger.js';
import { SmsSuppressedTwilioGateway } from '../../src/infra/twilio/sms-suppressed-gateway.js';
import { MockTwilioGateway } from '../harness/mock-twilio-gateway.js';

describe('SmsSuppressedTwilioGateway', () => {
  it('skips SMS without touching Twilio but delegates voice operations', async () => {
    const inner = new MockTwilioGateway();
    const gateway = new SmsSuppressedTwilioGateway(
      inner,
      createLogger('silent'),
    );

    const sms = await gateway.sendSms({
      to: '+15550001111',
      from: '+15550002222',
      body: 'should not send',
    });
    expect(sms.messageSid).toBe('SM_suppressed');
    expect(inner.sentSms).toHaveLength(0);

    const dial = await gateway.dialConferenceTarget({
      to: '+15550001111',
      from: '+15550002222',
      conferenceName: 'conf_1',
      statusCallbackUrl: 'https://example.test/status',
      twimlUrl: 'https://example.test/twiml',
    });
    expect(dial.callSid).toMatch(/^CA_MOCK_/);
    expect(inner.outboundCalls).toHaveLength(1);
  });
});
