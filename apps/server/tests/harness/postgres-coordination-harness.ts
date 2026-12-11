import { describe } from 'vitest';
import {
  CampaignSpecSchema,
  type CampaignSpec,
} from '@swarm-voice/contracts';
import { createCoordinatorRuntime } from '../../src/bootstrap/coordinator-runtime.js';
import type { DbClient } from '../../src/infra/db/client.js';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { PostgresClient } from '../../src/infra/db/postgres-client.js';
import { createLogger } from '../../src/infra/logger.js';
import type { FakeClock } from '../../src/infra/clock.js';
import type { SwarmCoordinator } from '../../src/modules/coordinator/swarm-coordinator.js';
import { EventBus } from '../../src/modules/coordinator/event-bus.js';

const DATABASE_URL = process.env['DATABASE_URL'];

/** Runs the suite only when a PostgreSQL DATABASE_URL is available. */
export function describePostgres(name: string, run: () => void): void {
  if (DATABASE_URL === undefined) {
    describe.skip(name, run);
    return;
  }
  describe(name, run);
}

/** Minimal two-target campaign used by the PostgreSQL coordination suites. */
export function makeCampaignSpec(campaignId: string): CampaignSpec {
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

export interface PostgresCoordinationHarness {
  connect(): Promise<DbClient>;
  runtimeFor(
    db: DbClient,
    clock: FakeClock,
    lockLeaseSec?: number,
  ): SwarmCoordinator;
  cleanup(): Promise<void>;
}

/**
 * Shares one PostgreSQL database across several coordinator instances and
 * closes every opened client after each test.
 */
export function createPostgresHarness(): PostgresCoordinationHarness {
  const clients: DbClient[] = [];
  return {
    async connect() {
      if (DATABASE_URL === undefined) {
        throw new Error('DATABASE_URL is required');
      }
      const client = new PostgresClient(DATABASE_URL);
      await runMigrations(client);
      clients.push(client);
      return client;
    },
    runtimeFor(db, clock, lockLeaseSec = 300) {
      return createCoordinatorRuntime({
        db,
        clock,
        logger: createLogger('silent'),
        eventBus: new EventBus(),
        lockLeaseSec,
      }).coordinator;
    },
    async cleanup() {
      while (clients.length > 0) {
        await clients.pop()?.close();
      }
    },
  };
}
