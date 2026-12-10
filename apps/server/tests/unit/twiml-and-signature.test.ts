import { describe, expect, it } from 'vitest';
import {
  buildBusinessConferenceTwiml,
  buildConversationRelayTwiml,
  escapeXml,
} from '../../src/infra/twilio/twiml-builder.js';
import {
  buildTwilioPublicUrl,
  computeTwilioSignature,
  createTwilioSignatureVerifier,
} from '../../src/infra/twilio/signature.js';

describe('twiml-builder', () => {
  it('builds business conference TwiML with required attributes', () => {
    const twiml = buildBusinessConferenceTwiml('camp-123-call-456');
    expect(twiml).toBe(
      '<Response><Dial>' +
        '<Conference beep="false" waitUrl="" endConferenceOnExit="true">' +
        'camp-123-call-456' +
        '</Conference>' +
        '</Dial></Response>',
    );
  });

  it('escapes XML special characters in conference name and ConversationRelay fields', () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');

    const confTwiml = buildBusinessConferenceTwiml('room<&>"\'1');
    expect(confTwiml).toContain('>room&lt;&amp;&gt;&quot;&apos;1</Conference>');

    const relayTwiml = buildConversationRelayTwiml({
      wsUrl: 'wss://example.com/ws?a=1&b=2',
      targetCallId: 'call<"1">',
      campaignId: "camp'2'",
    });
    expect(relayTwiml).toContain('url="wss://example.com/ws?a=1&amp;b=2"');
    expect(relayTwiml).toContain('<Parameter name="targetCallId" value="call&lt;&quot;1&quot;&gt;" />');
    expect(relayTwiml).toContain('<Parameter name="campaignId" value="camp&apos;2&apos;" />');
  });

  it('attaches the TAC conversation configuration only when configured', () => {
    const withConfig = buildConversationRelayTwiml({
      wsUrl: 'wss://voice.example.com/v1/relay',
      conversationConfiguration: 'conv_configuration_1',
    });
    expect(withConfig).toContain(
      'conversationConfiguration="conv_configuration_1"',
    );

    const withoutConfig = buildConversationRelayTwiml({
      wsUrl: 'wss://voice.example.com/v1/relay',
    });
    expect(withoutConfig).not.toContain('conversationConfiguration=');
  });

  it('emits all required ConversationRelay attributes and nested Parameter tags', () => {
    const twiml = buildConversationRelayTwiml({
      wsUrl: 'wss://voice.example.com/v1/relay',
      targetCallId: 'tc-01',
      campaignId: 'camp-01',
    });

    const requiredFragments = [
      '<Response><Connect><ConversationRelay ',
      'url="wss://voice.example.com/v1/relay"',
      'turnDetection="true"',
      'eotThreshold="0.8"',
      'turnMinSilence="300"',
      'speechTimeout="2000"',
      'ignoreBackchannel="true"',
      'echoPromptFiltering="true"',
      'interruptSensitivity="medium"',
      'deepgramSmartFormat="true"',
      'applicationReconnect="true"',
      'events="speaker-events tokens-played config-updated"',
      '<Parameter name="targetCallId" value="tc-01" />',
      '<Parameter name="campaignId" value="camp-01" />',
      '</ConversationRelay></Connect></Response>',
    ];

    for (const fragment of requiredFragments) {
      expect(twiml).toContain(fragment);
    }
  });
});

describe('twilio signature verifier', () => {
  const authToken = 'test-twilio-auth-token-12345';
  const verifier = createTwilioSignatureVerifier(authToken);

  it('reconstructs exact public URL from PUBLIC_BASE_URL and req.url with query string', () => {
    expect(
      buildTwilioPublicUrl('https://api.example.com/', '/v1/twilio/voice?targetCallId=tc-1'),
    ).toBe('https://api.example.com/v1/twilio/voice?targetCallId=tc-1');

    expect(
      buildTwilioPublicUrl('https://api.example.com', 'v1/twilio/voice?targetCallId=tc-1'),
    ).toBe('https://api.example.com/v1/twilio/voice?targetCallId=tc-1');
  });

  it('verifies valid X-Twilio-Signature against PUBLIC_BASE_URL + req.url', () => {
    const publicBaseUrl = 'https://proxy.swarmvoice.dev/';
    const requestUrl = '/v1/twilio/status?campaignId=camp-9&targetCallId=tc-3';
    const params: Record<string, string> = {
      CallSid: 'CA1234567890',
      CallStatus: 'in-progress',
      AccountSid: 'AC999',
    };

    const fullUrl = 'https://proxy.swarmvoice.dev/v1/twilio/status?campaignId=camp-9&targetCallId=tc-3';
    const validSig = computeTwilioSignature(authToken, fullUrl, params);

    expect(
      verifier.verify({
        publicBaseUrl,
        requestUrl,
        params,
        signature: validSig,
      }),
    ).toBe(true);
  });

  it('rejects missing, empty, or mismatched signatures', () => {
    const publicBaseUrl = 'https://proxy.swarmvoice.dev';
    const requestUrl = '/v1/twilio/status?campaignId=camp-9';
    const params: Record<string, string> = { CallSid: 'CA123' };
    const validSig = computeTwilioSignature(
      authToken,
      `${publicBaseUrl}${requestUrl}`,
      params,
    );

    expect(verifier.verify({ publicBaseUrl, requestUrl, params, signature: undefined })).toBe(false);
    expect(verifier.verify({ publicBaseUrl, requestUrl, params, signature: '' })).toBe(false);
    expect(
      verifier.verify({
        publicBaseUrl,
        requestUrl: '/v1/twilio/status?campaignId=camp-TAMPERED',
        params,
        signature: validSig,
      }),
    ).toBe(false);
    expect(
      verifier.verify({
        publicBaseUrl,
        requestUrl,
        params: { CallSid: 'CA999' },
        signature: validSig,
      }),
    ).toBe(false);
  });
});
