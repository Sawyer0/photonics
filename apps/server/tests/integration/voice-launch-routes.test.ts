import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CommandInboxRepo } from '../../src/infra/db/repositories/command-inbox.repo.js';
import { OutboxRepo } from '../../src/infra/db/repositories/outbox.repo.js';
import { VoiceLaunchService } from '../../src/modules/coordinator/voice-launch.js';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { setupServer, signTwilioParams } from '../harness/http-api-test-harness.js';

function makeSpec(): CampaignSpec {
  return {
    campaign_id: 'cmp_vl_route',
    plugin_id: 'quote-swarm',
    goal: 'Collect a brake quote',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14_000,
      coalesce_window_ms: 2_000,
      sms_fallback: false,
      user_phone: '+15559990000',
    },
    targets: [{ id: 't1', name: 'Bay Auto', phone: '+14155550101' }],
    max_concurrency: 1,
    fan_in_mode: 'FIRST_MATCH',
    commit_authority: 'AUTO_COMMIT',
  };
}

describe('Voice launch verification routes', () => {
  it('requires a signature and speaks the PIN only after live confirmation', async () => {
    const harness = await import('../harness/test-harness.js').then((m) =>
      m.createTestHarness(),
    );
    const onLaunchConfirmed = vi.fn().mockResolvedValue({ pin: '4321' });
    const voiceLaunchService = new VoiceLaunchService({
      db: harness.db,
      inboxRepo: new CommandInboxRepo(),
      outboxRepo: new OutboxRepo(),
      clock: harness.clock,
      onLaunchConfirmed,
    });
    await harness.coordinator.createCampaign(makeSpec());
    await voiceLaunchService.submitVoiceLaunchIntent({
      intentId: 'intent-1',
      idempotencyKey: 'idem-route-1',
      spec: makeSpec(),
      ownerPhone: '+15559990000',
      fromNumber: '+15550001111',
      twimlUrl: 'https://example.ngrok.io/twiml/voice-launch/intent-1',
      statusCallbackUrl:
        'https://example.ngrok.io/v1/webhooks/twilio/voice-launch-status/intent-1',
    });
    const server = await setupServer({ voiceLaunchService });
    try {
      const unsigned = await server.app.inject({
        method: 'POST',
        url: '/twiml/voice-launch/intent-1',
        payload: {},
      });
      expect(unsigned.statusCode).toBe(401);

      const verifyParams = { CallSid: 'CA_verify' };
      const verifyRes = await server.app.inject({
        method: 'POST',
        url: '/twiml/voice-launch/intent-1',
        headers: {
          'x-twilio-signature': signTwilioParams(
            '/twiml/voice-launch/intent-1',
            verifyParams,
          ),
        },
        payload: verifyParams,
      });
      expect(verifyRes.statusCode).toBe(200);
      expect(verifyRes.body).toContain('<Gather');
      expect(verifyRes.body).not.toContain('4321');

      const actionParams = { Digits: '1', CallSid: 'CA_verify' };
      const actionRes = await server.app.inject({
        method: 'POST',
        url: '/v1/webhooks/twilio/voice-launch/intent-1',
        headers: {
          'x-twilio-signature': signTwilioParams(
            '/v1/webhooks/twilio/voice-launch/intent-1',
            actionParams,
          ),
        },
        payload: actionParams,
      });
      expect(actionRes.statusCode).toBe(200);
      expect(actionRes.body).toContain('Your campaign PIN is 4 3 2 1');
      expect(onLaunchConfirmed).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
      await harness.close();
    }
  });

  it('records an unanswered verification as failed without retrying', async () => {
    const harness = await import('../harness/test-harness.js').then((m) =>
      m.createTestHarness(),
    );
    const inboxRepo = new CommandInboxRepo();
    const voiceLaunchService = new VoiceLaunchService({
      db: harness.db,
      inboxRepo,
      outboxRepo: new OutboxRepo(),
      clock: harness.clock,
      onLaunchConfirmed: async () => ({}),
    });
    await harness.coordinator.createCampaign(makeSpec());
    await voiceLaunchService.submitVoiceLaunchIntent({
      intentId: 'intent-2',
      idempotencyKey: 'idem-route-2',
      spec: makeSpec(),
      ownerPhone: '+15559990000',
      fromNumber: '+15550001111',
      twimlUrl: 'https://example.ngrok.io/twiml/voice-launch/intent-2',
      statusCallbackUrl:
        'https://example.ngrok.io/v1/webhooks/twilio/voice-launch-status/intent-2',
    });
    const server = await setupServer({ voiceLaunchService });
    try {
      const statusParams = { CallStatus: 'no-answer', CallSid: 'CA_verify_2' };
      const res = await server.app.inject({
        method: 'POST',
        url: '/v1/webhooks/twilio/voice-launch-status/intent-2',
        headers: {
          'x-twilio-signature': signTwilioParams(
            '/v1/webhooks/twilio/voice-launch-status/intent-2',
            statusParams,
          ),
        },
        payload: statusParams,
      });
      expect(res.statusCode).toBe(200);
      const command = await inboxRepo.getByIdempotencyKey(
        harness.db,
        'idem-route-2',
      );
      expect(command?.status).toBe('FAILED');
      const outbox = await harness.db.query<{ effect_type: string }>(
        'SELECT effect_type FROM effect_outbox',
      );
      expect(outbox).toHaveLength(1);

      await voiceLaunchService.submitVoiceLaunchIntent({
        intentId: 'intent-3',
        idempotencyKey: 'idem-route-3',
        spec: makeSpec(),
        ownerPhone: '+15559990000',
        fromNumber: '+15550001111',
        twimlUrl: 'https://example.ngrok.io/twiml/voice-launch/intent-3',
        statusCallbackUrl:
          'https://example.ngrok.io/v1/webhooks/twilio/voice-launch-status/intent-3',
      });
      const voicemailParams = {
        CallStatus: 'in-progress',
        AnsweredBy: 'machine_start',
        CallSid: 'CA_verify_3',
      };
      const voicemailRes = await server.app.inject({
        method: 'POST',
        url: '/v1/webhooks/twilio/voice-launch-status/intent-3',
        headers: {
          'x-twilio-signature': signTwilioParams(
            '/v1/webhooks/twilio/voice-launch-status/intent-3',
            voicemailParams,
          ),
        },
        payload: voicemailParams,
      });
      expect(voicemailRes.statusCode).toBe(200);
      const voicemailCommand = await inboxRepo.getByIdempotencyKey(
        harness.db,
        'idem-route-3',
      );
      expect(voicemailCommand?.status).toBe('FAILED');
      const durable = z
        .array(z.record(z.string(), z.unknown()))
        .parse(
          await harness.db.query(
            'SELECT input_json, result_json, error_message FROM campaign_commands',
          ),
        );
      expect(JSON.stringify(durable)).not.toContain('4321');
    } finally {
      await server.close();
      await harness.close();
    }
  });
});
