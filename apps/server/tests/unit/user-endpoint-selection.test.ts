import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';
import { UserEndpointRepo } from '../../src/infra/db/repositories/user-endpoint.repo.js';

const NOW = '2026-12-12T12:00:00.000Z';

async function seed(db: SqliteClient): Promise<void> {
  const repo = new UserEndpointRepo();
  await db.transaction(async (tx) => {
    await repo.upsert(tx, {
      id: 'ue_phone',
      userKey: 'owner',
      kind: 'phone',
      address: '+15550001111',
      createdAt: NOW,
    });
    await repo.upsert(tx, {
      id: 'ue_sip',
      userKey: 'owner',
      kind: 'sip',
      address: 'sip:dispatcher@pbx.example.com',
      createdAt: NOW,
    });
  });
}

describe('UserEndpointRepo primary endpoint selection', () => {
  it('keeps phone-first behavior when no preference is set', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      await seed(db);
      const primary = await db.transaction((tx) =>
        new UserEndpointRepo().findPrimaryByUserKey(tx, 'owner'),
      );
      expect(primary?.id).toBe('ue_phone');
    } finally {
      await db.close();
    }
  });

  it('dials the explicitly preferred SIP endpoint', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      await seed(db);
      const repo = new UserEndpointRepo();
      const selected = await db.transaction((tx) =>
        repo.setPrimaryEndpoint(tx, {
          userKey: 'owner',
          endpointId: 'ue_sip',
          nowIso: NOW,
        }),
      );
      expect(selected).toBe(true);
      const primary = await db.transaction((tx) =>
        repo.findPrimaryByUserKey(tx, 'owner'),
      );
      expect(primary?.id).toBe('ue_sip');
      expect(primary?.kind).toBe('sip');
    } finally {
      await db.close();
    }
  });

  it('rejects an endpoint that belongs to another user and can clear a preference', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      await seed(db);
      const repo = new UserEndpointRepo();
      const rejected = await db.transaction((tx) =>
        repo.setPrimaryEndpoint(tx, {
          userKey: 'someone_else',
          endpointId: 'ue_sip',
          nowIso: NOW,
        }),
      );
      expect(rejected).toBe(false);

      await db.transaction((tx) =>
        repo.setPrimaryEndpoint(tx, {
          userKey: 'owner',
          endpointId: 'ue_sip',
          nowIso: NOW,
        }),
      );
      await db.transaction((tx) => repo.clearPrimaryEndpoint(tx, 'owner'));
      const primary = await db.transaction((tx) =>
        repo.findPrimaryByUserKey(tx, 'owner'),
      );
      expect(primary?.id).toBe('ue_phone');
    } finally {
      await db.close();
    }
  });
});
