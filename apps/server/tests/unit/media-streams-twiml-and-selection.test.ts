import { describe, expect, it } from 'vitest';
import { CampaignSpecSchema, type CampaignSpec } from '@swarm-voice/contracts';
import { buildMediaStreamsTwiml } from '../../src/infra/twilio/twiml-builder.js';
import {
  selectVoiceTransport,
} from '../../src/modules/channel-router/voice-transport-selection.js';

function specWithTransport(transport: string | undefined): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: 'camp-1',
    plugin_id: 'quote-swarm',
    goal: 'Book a load',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {},
    targets: [
      {
        id: 'camp-1:t1',
        name: 'Acme',
        phone: '+15551234567',
        ...(transport === undefined ? {} : { metadata: { transport } }),
      },
    ],
  });
}

describe('buildMediaStreamsTwiml', () => {
  it('starts a bidirectional stream carrying the relay parameters', () => {
    const twiml = buildMediaStreamsTwiml({
      wsUrl: 'wss://example.test/v1/ws/media-streams',
      targetCallId: 'camp-1:t1',
      campaignId: 'camp-1',
      actorMode: 'COUNTERPARTY',
      callerNumber: '+15550001111',
      twilioNumber: '+15550002222',
    });

    expect(twiml).toContain('<Start><Stream url="wss://example.test/v1/ws/media-streams"');
    expect(twiml).toContain('track="inbound_track"');
    expect(twiml).toContain('<Parameter name="targetCallId" value="camp-1:t1" />');
    expect(twiml).toContain('<Parameter name="actorMode" value="COUNTERPARTY" />');
    expect(twiml).toContain('<Pause length="3600"/>');
  });
});

describe('selectVoiceTransport', () => {
  it('stays on ConversationRelay when the flag is off', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: false,
      spec: specWithTransport('media_streams'),
      targetCallId: 'camp-1:t1',
    })).toBe('conversation_relay');
  });

  it('stays on ConversationRelay when the target does not opt in', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: true,
      spec: specWithTransport(undefined),
      targetCallId: 'camp-1:t1',
    })).toBe('conversation_relay');
  });

  it('selects Media Streams only for an opted-in target', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: true,
      spec: specWithTransport('media_streams'),
      targetCallId: 'camp-1:t1',
    })).toBe('media_streams');
  });

  it('falls back to ConversationRelay for an unknown target', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: true,
      spec: specWithTransport('media_streams'),
      targetCallId: 'camp-1:missing',
    })).toBe('conversation_relay');
  });

  it('routes inbound triage to Media Streams when it is available', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: true,
      spec: specWithTransport('media_streams'),
      targetCallId: 'camp-1:t1',
      actorMode: 'INBOUND_TRIAGE',
    })).toBe('media_streams');
  });

  it('keeps inbound triage on ConversationRelay when Media Streams is off', () => {
    expect(selectVoiceTransport({
      mediaStreamsEnabled: false,
      spec: undefined,
      targetCallId: undefined,
      actorMode: 'INBOUND_TRIAGE',
    })).toBe('conversation_relay');
  });
});
