import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '../../src/infra/db/migrations');

describe('003_campaign_behavior_hardening migration', () => {
  it('applies cleanly on SQLite and adds hardening columns and coalescing index', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      const campaignCols = await db.query<{ name: string }>(
        `PRAGMA table_info(campaigns)`,
      );
      const campaignColNames = campaignCols.map((r) => r.name);
      expect(campaignColNames).toContain('lock_acquired_at');
      expect(campaignColNames).toContain('twilio_from_number');
      expect(campaignColNames).toContain('near_misses_json');

      const checkpointCols = await db.query<{ name: string }>(
        `PRAGMA table_info(call_checkpoints)`,
      );
      expect(checkpointCols.map((r) => r.name)).toContain('caveats_json');

      const suppressionCols = await db.query<{ name: string }>(
        `PRAGMA table_info(suppressions)`,
      );
      expect(suppressionCols.map((r) => r.name)).toContain('campaign_id');

      await db.execute(
        `INSERT INTO campaigns (campaign_id, status, blackboard_version, spec_json, blackboard_json, verified_user_facts_json, created_at, updated_at)
         VALUES ('cmp_1', 'ACTIVE', 1, '{}', '{}', '{}', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z')`,
      );
      await db.execute(
        `INSERT INTO hitl_escalations (escalation_id, campaign_id, fact_key_hash, missing_fact_keys_json, status, created_at, updated_at)
         VALUES ('esc_1', 'cmp_1', 'hash_1', '["a"]', 'AWAITING_ASYNC_REPLY', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z')`,
      );
      await expect(
        db.execute(
          `INSERT INTO hitl_escalations (escalation_id, campaign_id, fact_key_hash, missing_fact_keys_json, status, created_at, updated_at)
           VALUES ('esc_2', 'cmp_1', 'hash_1', '["a"]', 'AWAITING_ASYNC_REPLY', '2026-12-02T10:00:01Z', '2026-12-02T10:00:01Z')`,
        ),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it('has matching PostgreSQL migration for 003_campaign_behavior_hardening', () => {
    const pgSql = readFileSync(
      join(MIGRATIONS_DIR, 'postgres/003_campaign_behavior_hardening.sql'),
      'utf8',
    );
    expect(pgSql).toContain('lock_acquired_at');
    expect(pgSql).toContain('twilio_from_number');
    expect(pgSql).toContain('near_misses_json');
    expect(pgSql).toContain('caveats_json');
    expect(pgSql).toContain('campaign_id');
    expect(pgSql).toContain('idx_hitl_open_coalesce');
    expect(pgSql).toContain('AWAITING_ASYNC_REPLY');
  });
});
