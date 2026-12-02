import { vi } from 'vitest';
import type { SharedBlackboard } from '@swarm-voice/contracts';
import type { DbClient, DbTransaction } from '../../src/infra/db/client.js';
import type { IdempotencyRepo } from '../../src/infra/db/repositories/idempotency.repo.js';
import type { Logger } from '../../src/infra/logger.js';

export function createMockLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger;
}

export function createFakeDb(): DbClient {
  const transaction = { dialect: 'sqlite' } as unknown as DbTransaction;
  return {
    dialect: 'sqlite',
    transaction: async <T>(run: (tx: DbTransaction) => Promise<T>): Promise<T> =>
      run(transaction),
  } as unknown as DbClient;
}

export function createBlackboard(status: SharedBlackboard['status']): SharedBlackboard {
  return {
    campaign_id: 'cmp_1',
    status,
    blackboard_version: 1,
    directive: 'CONTINUE',
    verified_user_facts: {},
    best_candidate: null,
    lock_state: { status: 'UNLOCKED' },
    active_call_count: 1,
    updated_at: '2026-12-02T12:00:00.000Z',
  };
}

export function createIdempotencyRepo(): IdempotencyRepo {
  const claimedKeys = new Set<string>();
  return {
    tryClaim: vi.fn().mockImplementation(async (_tx: DbTransaction, key: string) => {
      if (claimedKeys.has(key)) {
        return false;
      }
      claimedKeys.add(key);
      return true;
    }),
  } as unknown as IdempotencyRepo;
}
