import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CampaignSpecSchema,
  type CampaignSpec,
} from '@swarm-voice/contracts';
import { createCoordinatorRuntime } from '../../src/bootstrap/coordinator-runtime.js';
import { FakeClock } from '../../src/infra/clock.js';
import type { DbClient } from '../../src/infra/db/client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { PostgresClient } from '../../src/infra/db/postgres-client.js';
import { createLogger } from '../../src/infra/logger.js';
import { EventBus } from '../../src/modules/coordinator/event-bus.js';

const DATABASE_URL = process.env['DATABASE_URL'];
const describePostgres = DATABASE_URL === undefined ? describe.skip : describe;

function makeSpec(campaignId: string): CampaignSpec {
  return CampaignSpecSchema.parse({
    campaign_id: campaignId,
    plugin_id: 'quote-swarm',
    goal: 'Multi-instance ordering check',
    hard_constraints: [],
    ranking_rules: [],
    hitl_policy: {},
    targets: [
      { id: 't1', name: 'Shop A', phone: '+14155550101' },
      { id: 't2', name: 'Shop B', phone: '+14155550102' },
    ],
  });
}

/**
 * Runs against a real PostgreSQL when DATABASE_URL is set (for example the
 * docker-compose service). Skipped otherwise so the default suite stays
 * dialect-independent.
 */
describePostgres('durable coordination on PostgreSQL', () => {
  const clients: DbClient[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      await clients.pop()?.close();
    }
  });

  async function connect(): Promise<DbClient> {
    if (DATABASE_URL === undefined) {
      throw new Error('DATABASE_URL is required');
    }
    const client = new PostgresClient(DATABASE_URL);
    await runMigrations(client);
    clients.push(client);
    return client;
  }

  function runtimeFor(db: DbClient, clock: FakeClock) {
    return createCoordinatorRuntime({
      db,
      clock,
      logger: createLogger('silent'),
      eventBus: new EventBus(),
      lockLeaseSec: 300,
    }).coordinator;
  }

  it('orders a lock across two instances and survives an instance restart', async () => {
    const dbA = await connect();
    const dbB = await connect();
    const clock = new FakeClock('2026-12-11T12:00:00.000Z');
    const instanceA = runtimeFor(dbA, clock);
    const instanceB = runtimeFor(dbB, clock);
    const campaignId = `cmp_pg_${randomUUID().replaceAll('-', '')}`;
    const spec = makeSpec(campaignId);

    const created = await instanceA.createCampaign(spec);
    const observedByB = await instanceB.getBlackboard(campaignId);
    expect(observedByB.blackboard_version).toBe(created.blackboard_version);

    // Each command drain holds the campaign worker lease for 30s; advance
    // the clock so the next instance can claim the following command.
    clock.advanceByMs(31_000);
    const lockA = await instanceA.requestCommitLock({
      campaignId,
      targetCallId: `${campaignId}:t1`,
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockA.granted).toBe(true);

    clock.advanceByMs(31_000);
    const lockB = await instanceB.requestCommitLock({
      campaignId,
      targetCallId: `${campaignId}:t2`,
      expectedBlackboardVersion: created.blackboard_version,
    });
    expect(lockB.granted).toBe(false);

    // Simulate a process restart of instance B against the same database.
    clock.advanceByMs(31_000);
    const dbC = await connect();
    const instanceC = runtimeFor(dbC, clock);
    const replayed = await instanceC.replayCampaign(campaignId);
    expect(replayed.lock_state.status).toBe('LOCKED');
    expect(replayed.lock_state.holder_call_id).toBe(`${campaignId}:t1`);

    const leaseToken =
      lockA.blackboard.lock_state.status === 'LOCKED'
        ? lockA.blackboard.lock_state.lease_token
        : undefined;
    expect(leaseToken).toBeDefined();
    const confirmed = await instanceC.confirmCommit({
      campaignId,
      targetCallId: `${campaignId}:t1`,
      leaseToken: leaseToken ?? '',
    });
    expect(confirmed.status).toBe('BOOKED');

    const observedByA = await instanceA.getBlackboard(campaignId);
    expect(observedByA.status).toBe('BOOKED');
  });
});
