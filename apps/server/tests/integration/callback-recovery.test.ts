import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CampaignSpec } from '@swarm-voice/contracts';
import { CheckpointRepo } from '../../src/infra/db/repositories/checkpoint.repo.js';
import { CampaignRepo } from '../../src/infra/db/repositories/campaign.repo.js';
import { RoutingRepo } from '../../src/infra/db/repositories/routing.repo.js';
import { CallbackRecovery } from '../../src/modules/channel-router/callback-recovery.js';
import { createTestHarness, type TestHarness } from '../harness/test-harness.js';

const TWILIO_NUMBER = '+15550001111';
const CALLER_NUMBER = '+15552223333';

function makeSpec(campaignId: string, goal: string): CampaignSpec {
  return {
    campaign_id: campaignId,
    plugin_id: 'quote-swarm',
    goal,
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {
      ring_timeout_ms: 14_000,
      coalesce_window_ms: 2_000,
      sms_fallback: false,
    },
    targets: [{ id: 't1', name: 'Bay Auto', phone: '+14155550101' }],
    max_concurrency: 1,
    fan_in_mode: 'COLLECT_AND_RANK',
    commit_authority: 'AUTO_COMMIT',
  };
}

async function seedRoute(
  harness: TestHarness,
  campaignId: string,
  targetCallId: string,
  createdIso = '2026-12-02T11:00:00.000Z',
  remoteEndpoint = '+14155550101',
): Promise<void> {
  await harness.db.transaction((tx) =>
    new RoutingRepo().upsertRoute(tx, {
      twilio_number: TWILIO_NUMBER,
      remote_endpoint: remoteEndpoint,
      route_role: 'COUNTERPARTY',
      route_kind: 'voice',
      campaign_id: campaignId,
      target_call_id: targetCallId,
      expires_at: '2027-01-01T00:00:00.000Z',
      created_at: createdIso,
    }),
  );
}

async function seedAnchor(
  harness: TestHarness,
  targetCallId: string,
  anchor: { contact_name?: string; reference_id?: string; summary: string },
): Promise<void> {
  const repo = new CheckpointRepo();
  await harness.db.transaction(async (tx) => {
    const row = await repo.findById(tx, targetCallId);
    if (row === null) {
      throw new Error(`missing checkpoint ${targetCallId}`);
    }
    const checkpoint = JSON.parse(row.checkpoint_json) as Record<string, unknown>;
    checkpoint['resume_anchor'] = {
      turn_index: 0,
      captured_at: '2026-12-02T12:00:00.000Z',
      ...anchor,
    };
    await repo.upsert(tx, {
      ...row,
      checkpoint_json: JSON.stringify(checkpoint),
    });
  });
}

function makeRecovery(harness: TestHarness): CallbackRecovery {
  return new CallbackRecovery({
    db: harness.db,
    clock: harness.clock,
    campaignRepo: new CampaignRepo(),
    checkpointRepo: new CheckpointRepo(),
    routingRepo: new RoutingRepo(),
  });
}

describe('CallbackRecovery', () => {
  it('binds a unique campaign match to the caller alternate line', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      await seedAnchor(harness, 'cmp_cb1:t1', {
        contact_name: 'Dana Reyes',
        summary: 'Spoke with Dana about the brake quote',
      });

      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: CALLER_NUMBER,
        hints: { contactName: 'Dana' },
      });
      expect(result.kind).toBe('UNIQUE');
      if (result.kind !== 'UNIQUE') { throw new Error('expected unique'); }
      expect(result.checkpoint.target_call_id).toBe('cmp_cb1:t1');
      expect(result.blackboard.status).toBe('ACTIVE');

      const bound = await harness.db.transaction((tx) =>
        new RoutingRepo().findActiveRoutes(
          tx,
          TWILIO_NUMBER,
          CALLER_NUMBER,
          'voice',
          '2026-12-02T12:00:00.000Z',
        ),
      );
      expect(bound[0]?.target_call_id).toBe('cmp_cb1:t1');
    } finally {
      await harness.close();
    }
  });

  it('returns disambiguation hints when multiple campaigns match', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a windshield quote'),
      );
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb2', 'Collect a windshield quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1', undefined, '+14155550101');
      await seedRoute(harness, 'cmp_cb2', 'cmp_cb2:t1', undefined, '+14155550102');

      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: CALLER_NUMBER,
        hints: { topic: 'windshield' },
      });
      expect(result.kind).toBe('AMBIGUOUS');
      expect(result.candidates).toHaveLength(2);
    } finally {
      await harness.close();
    }
  });

  it('reports no match and leaves campaigns untouched', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: CALLER_NUMBER,
        hints: { contactName: 'Nobody' },
      });
      expect(result.kind).toBe('NONE');
      expect(
        (await harness.coordinator.getBlackboard('cmp_cb1')).status,
      ).toBe('ACTIVE');
    } finally {
      await harness.close();
    }
  });

  it('closes recently finished campaigns politely without reopening them', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      await harness.coordinator.cancelCampaign('cmp_cb1', 'done for the day');

      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: CALLER_NUMBER,
        hints: {},
      });
      expect(result.kind).toBe('CLOSED');
      expect(
        (await harness.coordinator.getBlackboard('cmp_cb1')).status,
      ).toBe('CANCELLED');
    } finally {
      await harness.close();
    }
  });

  it('ignores terminal campaigns closed more than 24 hours ago', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      await harness.coordinator.cancelCampaign('cmp_cb1', 'done');
      harness.clock.advanceByMs(25 * 60 * 60 * 1000);
      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: CALLER_NUMBER,
        hints: {},
      });
      expect(result.kind).toBe('NONE');
    } finally {
      await harness.close();
    }
  });

  it('does not bind an unverified caller with no hints to an active campaign', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      const unknownCaller = '+15550009999';
      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: unknownCaller,
        hints: {},
      });
      expect(result.kind).toBe('NONE');
      const bound = await harness.db.transaction((tx) =>
        new RoutingRepo().findActiveRoutes(
          tx,
          TWILIO_NUMBER,
          unknownCaller,
          'voice',
          '2026-12-02T12:00:00.000Z',
        ),
      );
      expect(bound).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  it('gives closure for a booked campaign reached on an alternate line without reopening it', async () => {
    const harness = await createTestHarness();
    try {
      await harness.coordinator.createCampaign(
        makeSpec('cmp_cb1', 'Collect a brake quote'),
      );
      await seedRoute(harness, 'cmp_cb1', 'cmp_cb1:t1');
      await seedAnchor(harness, 'cmp_cb1:t1', {
        reference_id: 'REF-42',
        summary: 'Booking reference shared',
      });
      await harness.db.transaction(async (tx) => {
        const rows = await tx.query<{ blackboard_json: string }>(
          'SELECT blackboard_json FROM campaigns WHERE campaign_id = $1',
          ['cmp_cb1'],
        );
        const blackboard = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(rows[0]?.blackboard_json ?? '{}'));
        blackboard['status'] = 'BOOKED';
        await tx.execute(
          `UPDATE campaigns
           SET status = 'BOOKED', blackboard_json = $1, updated_at = '2026-12-02T12:00:00.000Z'
           WHERE campaign_id = $2`,
          [JSON.stringify(blackboard), 'cmp_cb1'],
        );
      });

      const result = await makeRecovery(harness).recover({
        twilioNumber: TWILIO_NUMBER,
        callerNumber: '+15557778888',
        hints: { referenceId: 'REF-42' },
      });
      expect(result.kind).toBe('CLOSED');
      expect(
        (await harness.coordinator.getBlackboard('cmp_cb1')).status,
      ).toBe('BOOKED');

      const alternateRoute = await harness.db.transaction((tx) =>
        new RoutingRepo().findActiveRoutes(
          tx,
          TWILIO_NUMBER,
          '+15557778888',
          'voice',
          '2026-12-02T12:00:00.000Z',
        ),
      );
      expect(alternateRoute).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });
});
