import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import type { CoordinatorEvent } from '@swarm-voice/contracts';
import { FakeClock, toUtcIso } from '../../src/infra/clock.js';
import { CommandInboxRepo } from '../../src/infra/db/repositories/command-inbox.repo.js';
import { OutboxRepo } from '../../src/infra/db/repositories/outbox.repo.js';
import {
  RedisEventBackplane,
  type RedisPubSubClient,
} from '../../src/infra/pubsub/event-backplane.js';
import type { TwilioGateway } from '../../src/infra/twilio/twilio-gateway.js';
import { OutboxDispatcher } from '../../src/modules/coordinator/outbox-dispatcher.js';
import { VoiceLaunchService } from '../../src/modules/coordinator/voice-launch.js';
import {
  createPostgresHarness,
  describePostgres,
  makeCampaignSpec,
} from '../harness/postgres-coordination-harness.js';

const NOW = '2026-12-11T12:00:00.000Z';

function makeTwilio(onDial: () => void): TwilioGateway {
  return {
    dialConferenceTarget: async () => ({ callSid: 'CA_TARGET' }),
    attachAiParticipant: async () => ({ callSid: 'CA_AI' }),
    setParticipantHold: async () => {},
    setParticipantMuted: async () => {},
    completeConference: async () => {},
    bridgeUserTakeover: async () => ({ callSid: 'CA_BRIDGE' }),
    disconnectParticipant: async () => {},
    dialUserHitl: async () => {
      onDial();
      return { callSid: 'CA_USER' };
    },
    cancelCall: async () => {},
    redirectCall: async () => {},
    listConferenceParticipants: async () => [],
    sendSms: async () => ({ messageSid: 'SM_1' }),
    mintVoiceToken: async () => 'tok',
  };
}

/** In-memory Redis stand-in so two backplanes can exchange one message. */
class LoopbackRedis implements RedisPubSubClient {
  public static readonly channels = new Map<string, Set<(message: string) => void>>();

  public async publish(channel: string, message: string): Promise<number> {
    for (const listener of LoopbackRedis.channels.get(channel) ?? []) {
      listener(message);
    }
    return 1;
  }

  public async subscribe(
    channel: string,
    listener: (message: string, channel: string) => void,
  ): Promise<void> {
    const set = LoopbackRedis.channels.get(channel) ?? new Set();
    set.add((message) => { listener(message, channel); });
    LoopbackRedis.channels.set(channel, set);
  }

  public async unsubscribe(channel: string): Promise<void> {
    LoopbackRedis.channels.delete(channel);
  }

  public async quit(): Promise<void> {}
}

describePostgres('durable coordination recovery on PostgreSQL', () => {
  const harness = createPostgresHarness();
  afterEach(harness.cleanup);

  it('recovers an expired outbox claim and never redials a one-attempt effect', async () => {
    const dbA = await harness.connect();
    const dbB = await harness.connect();
    const clock = new FakeClock(NOW);
    const outboxRepo = new OutboxRepo();
    const campaignId = `cmp_pg_outbox_${randomUUID().replaceAll('-', '')}`;
    const effectId = `effect_${randomUUID()}`;
    const nowIso = clock.now().toISOString();
    await dbA.execRaw('DELETE FROM effect_outbox');

    await dbA.transaction((tx) =>
      outboxRepo.enqueue(tx, {
        effectId,
        campaignId,
        targetCallId: `${campaignId}:t1`,
        commandId: null,
        effectType: 'DIAL_USER_HITL',
        payloadJson: JSON.stringify({
          to: '+15550001111',
          from: '+15550002222',
          twimlUrl: 'https://example.test/twiml',
          statusCallbackUrl: 'https://example.test/status',
          timeoutSeconds: 14,
        }),
        nowIso,
      }),
    );

    const claimA = await outboxRepo.claimPending(dbA, {
      claimToken: 'claim-a',
      nowIso,
      claimExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(claimA).toHaveLength(1);

    const blocked = await outboxRepo.claimPending(dbB, {
      claimToken: 'claim-b',
      nowIso,
      claimExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(blocked).toHaveLength(0);

    clock.advanceByMs(31_000);
    const laterIso = clock.now().toISOString();
    const claimB = await outboxRepo.claimPending(dbB, {
      claimToken: 'claim-b',
      nowIso: laterIso,
      claimExpiresAt: toUtcIso(clock.nowMs() + 30_000),
    });
    expect(claimB).toHaveLength(1);
    expect(claimB[0]?.attempt_count).toBe(2);

    // Let the second claim expire so the dispatcher has to recover it.
    clock.advanceByMs(31_000);
    let dials = 0;
    const dispatcher = new OutboxDispatcher({
      db: dbB,
      outboxRepo,
      clock,
      twilioGateway: makeTwilio(() => { dials += 1; }),
      generateToken: () => 'dispatcher-token',
    });
    const summary = await dispatcher.dispatchPending();
    expect(dials).toBe(0);
    expect(summary.unresolved).toBe(1);

    const row = await dbB.transaction((tx) => outboxRepo.findById(tx, effectId));
    expect(row?.status).toBe('UNRESOLVED');
    expect(row?.provider_ref).toBeNull();
  });

  it('delivers events between instances through the pub/sub backplane', async () => {
    const backplaneA = new RedisEventBackplane({
      publisher: new LoopbackRedis(),
      subscriber: new LoopbackRedis(),
    });
    const backplaneB = new RedisEventBackplane({
      publisher: new LoopbackRedis(),
      subscriber: new LoopbackRedis(),
    });
    const received: CoordinatorEvent[] = [];
    const unsubscribe = backplaneA.subscribe('cmp_backplane', (event) => {
      received.push(event);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const event: CoordinatorEvent = {
      type: 'LOCK_GRANTED',
      campaign_id: 'cmp_backplane',
      target_call_id: 'cmp_backplane:t1',
      lease_token: 'lease-1',
      lock_expires_at: '2026-12-11T12:01:00.000Z',
      blackboard_version: 2,
      occurred_at: NOW,
    };
    await backplaneB.publish('cmp_backplane', event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toEqual([event]);
    unsubscribe();
    await backplaneA.close();
    await backplaneB.close();
  });

  it('keeps a pending voice-launch intent durable until confirmed', async () => {
    const dbA = await harness.connect();
    const dbB = await harness.connect();
    const clock = new FakeClock(NOW);
    const campaignId = `cmp_pg_launch_${randomUUID().replaceAll('-', '')}`;
    const intentId = `intent_${randomUUID()}`;
    const spec = makeCampaignSpec(campaignId);
    let launches = 0;
    const buildService = (db: Awaited<ReturnType<typeof harness.connect>>) =>
      new VoiceLaunchService({
        db,
        inboxRepo: new CommandInboxRepo(),
        outboxRepo: new OutboxRepo(),
        clock,
        onLaunchConfirmed: async () => {
          launches += 1;
        },
      });

    await buildService(dbA).submitVoiceLaunchIntent({
      intentId,
      idempotencyKey: `launch-${intentId}`,
      spec,
      ownerPhone: '+15559990000',
      fromNumber: '+15550001111',
      twimlUrl: 'https://example.test/twiml/owner',
      statusCallbackUrl: 'https://example.test/status',
    });
    expect(launches).toBe(0);

    const result = await buildService(dbB).handleVerificationOutcome({
      intentId,
      outcome: 'CONFIRMED_SPEECH',
    });
    expect(result.launched).toBe(true);
    expect(launches).toBe(1);

    const replay = await buildService(dbA).handleVerificationOutcome({
      intentId,
      outcome: 'CONFIRMED_SPEECH',
    });
    expect(replay.reason).toBe('ALREADY_PROCESSED');
    expect(launches).toBe(1);
  });
});
