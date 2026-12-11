import { describe, expect, it, vi } from 'vitest';
import { redirectTriageToRelay } from '../../src/api/ws/media-streams-triage-fallback.js';
import { createLogger } from '../../src/infra/logger.js';

describe('redirectTriageToRelay', () => {
  it('redirects the call to ConversationRelay instead of closing it', async () => {
    interface RedirectCallOptions {
      readonly callSid: string;
      readonly twiml: string;
    }
    const redirectCall = vi.fn(async (_options: RedirectCallOptions): Promise<void> => {});
    const redirected = await redirectTriageToRelay(
      {
        twilioGateway: { redirectCall },
        conversationRelayWsUrl: 'wss://example.test/v1/ws/conversation-relay',
        logger: createLogger('silent'),
      },
      {
        callSid: 'CA_1',
        actorMode: 'INBOUND_TRIAGE',
        callerNumber: '+15551112222',
        twilioNumber: '+15559990000',
        correlation: { call_sid: 'CA_1' },
      },
    );

    expect(redirected).toBe(true);
    expect(redirectCall).toHaveBeenCalledTimes(1);
    const redirect = redirectCall.mock.calls[0]?.[0];
    expect(redirect?.callSid).toBe('CA_1');
    expect(redirect?.twiml).toContain('<ConversationRelay');
    expect(redirect?.twiml).toContain('name="actorMode" value="INBOUND_TRIAGE"');
    expect(redirect?.twiml).toContain('name="callerNumber" value="+15551112222"');
  });

  it('reports failure without throwing so the call stays open', async () => {
    const redirectCall = vi.fn(async () => {
      throw new Error('twilio unavailable');
    });
    const redirected = await redirectTriageToRelay(
      {
        twilioGateway: { redirectCall },
        conversationRelayWsUrl: 'wss://example.test/v1/ws/conversation-relay',
        logger: createLogger('silent'),
      },
      {
        callSid: 'CA_1',
        actorMode: 'USER_HITL',
        correlation: { call_sid: 'CA_1' },
      },
    );

    expect(redirected).toBe(false);
    expect(redirectCall).toHaveBeenCalledTimes(1);
  });

  it('does nothing but log when the gateway is not wired', async () => {
    const redirected = await redirectTriageToRelay(
      {
        conversationRelayWsUrl: 'wss://example.test/v1/ws/conversation-relay',
        logger: createLogger('silent'),
      },
      {
        callSid: 'CA_1',
        actorMode: 'INBOUND_TRIAGE',
        correlation: {},
      },
    );

    expect(redirected).toBe(false);
  });
});
