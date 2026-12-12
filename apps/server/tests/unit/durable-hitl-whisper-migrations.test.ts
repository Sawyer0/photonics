import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '../../src/infra/db/migrations');

describe('005_durable_hitl_whisper migration', () => {
  it('creates the owner lease and whisper context tables on SQLite', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      const leaseCols = await db.query<{ name: string; pk: number }>(
        'PRAGMA table_info(user_endpoint_dial_leases)',
      );
      expect(leaseCols.map((row) => row.name)).toEqual([
        'user_endpoint',
        'escalation_id',
        'campaign_id',
        'expires_at',
        'created_at',
        'updated_at',
      ]);
      expect(leaseCols.find((row) => row.name === 'user_endpoint')?.pk).toBe(1);

      const contextCols = await db.query<{ name: string }>(
        'PRAGMA table_info(hitl_whisper_context)',
      );
      const names = contextCols.map((row) => row.name);
      expect(names).toContain('conference_sid');
      expect(names).toContain('business_call_sid');
      expect(names).toContain('user_call_sid');
      expect(names).toContain('load_id');

      await db.execute(
        `INSERT INTO user_endpoint_dial_leases
          (user_endpoint, escalation_id, campaign_id, expires_at, created_at, updated_at)
         VALUES ('+15550001111', 'esc_1', 'cmp_1', '2026-12-10T12:00:20Z',
                 '2026-12-10T12:00:00Z', '2026-12-10T12:00:00Z')`,
      );
      await expect(
        db.execute(
          `INSERT INTO user_endpoint_dial_leases
            (user_endpoint, escalation_id, campaign_id, expires_at, created_at, updated_at)
           VALUES ('+15550001111', 'esc_2', 'cmp_2', '2026-12-10T12:00:20Z',
                   '2026-12-10T12:00:00Z', '2026-12-10T12:00:00Z')`,
        ),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it('has a matching PostgreSQL migration', () => {
    const pgSql = readFileSync(
      join(MIGRATIONS_DIR, 'postgres/005_durable_hitl_whisper.sql'),
      'utf8',
    );
    expect(pgSql).toContain('user_phone_dial_leases');
    expect(pgSql).toContain('hitl_whisper_context');
    expect(pgSql).toContain('escalation_id');

    const renameSql = readFileSync(
      join(MIGRATIONS_DIR, 'postgres/009_dial_endpoint_table.sql'),
      'utf8',
    );
    expect(renameSql).toContain(
      'ALTER TABLE user_phone_dial_leases RENAME TO user_endpoint_dial_leases',
    );
  });
});
