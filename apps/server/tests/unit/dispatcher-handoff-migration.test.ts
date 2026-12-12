import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '../../src/infra/db/migrations');

const INSERT_HANDOFF =
  `INSERT INTO dispatcher_handoffs
    (handoff_id, campaign_id, target_call_id, business_call_sid,
     escalation_reason, mode, status, payload_json, attempt_count,
     created_at, updated_at)
   VALUES ('ho_1', 'cmp_1', 'cmp_1:t1', 'CA_1', 'breakdown', 'studio',
           'PENDING', '{}', 1, '2026-12-12T12:00:00Z', '2026-12-12T12:00:00Z')`;

describe('010_dispatcher_handoffs migration', () => {
  it('creates the handoff attempt table on SQLite', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      const columns = await db.query<{ name: string; pk: number }>(
        'PRAGMA table_info(dispatcher_handoffs)',
      );
      expect(columns.map((row) => row.name)).toEqual([
        'handoff_id',
        'campaign_id',
        'target_call_id',
        'business_call_sid',
        'escalation_reason',
        'mode',
        'status',
        'payload_json',
        'attempt_count',
        'created_at',
        'updated_at',
      ]);
      expect(columns.find((row) => row.name === 'handoff_id')?.pk).toBe(1);

      await db.execute(INSERT_HANDOFF);
      await expect(db.execute(INSERT_HANDOFF)).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it('has a matching PostgreSQL migration', () => {
    const pgSql = readFileSync(
      join(migrationsDir, 'postgres/010_dispatcher_handoffs.sql'),
      'utf8',
    );
    expect(pgSql).toContain('dispatcher_handoffs');
    expect(pgSql).toContain('handoff_id TEXT PRIMARY KEY');
    expect(pgSql).toContain('status TEXT NOT NULL');
  });
});
