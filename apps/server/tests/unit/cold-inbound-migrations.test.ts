import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '../../src/infra/db/migrations');

describe('004_cold_inbound migration', () => {
  it('adds PIN state and role-aware caller routes on SQLite', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      const campaignCols = await db.query<{ name: string }>(
        'PRAGMA table_info(campaigns)',
      );
      const campaignColNames = campaignCols.map((row) => row.name);
      expect(campaignColNames).toContain('user_pin_hash');
      expect(campaignColNames).toContain('failed_pin_attempts');

      const routeCols = await db.query<{ name: string; pk: number }>(
        'PRAGMA table_info(caller_id_routes)',
      );
      expect(routeCols.map((row) => row.name)).toContain('route_role');
      expect(
        routeCols.find((row) => row.name === 'route_role')?.pk,
      ).toBeGreaterThan(0);

      await db.execute(
        `INSERT INTO campaigns (campaign_id, status, blackboard_version, spec_json, blackboard_json, verified_user_facts_json, created_at, updated_at)
         VALUES ('cmp_1', 'ACTIVE', 1, '{}', '{}', '{}', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z')`,
      );
      await db.execute(
        `INSERT INTO call_checkpoints (target_call_id, campaign_id, target_id, target_name, target_phone, status, attempt_count, twilio_call_sid, conference_name, counterparty_type, checkpoint_json, created_at, updated_at)
         VALUES ('cmp_1:t1', 'cmp_1', 't1', 'Alpha', '+14155550101', 'QUEUED', 0, NULL, NULL, 'UNKNOWN', '{}', '2026-12-02T10:00:00Z', '2026-12-02T10:00:00Z')`,
      );
      const insertRoute = (role: string) =>
        db.execute(
          `INSERT INTO caller_id_routes
            (twilio_number, remote_endpoint, route_role, route_kind, campaign_id, target_call_id, expires_at, created_at)
           VALUES ('+15550001111', '+15559990000', $1, 'voice', 'cmp_1', 'cmp_1:t1', '2027-01-01T00:00:00Z', '2026-12-02T10:00:00Z')`,
          [role],
        );
      await insertRoute('COUNTERPARTY');
      await insertRoute('USER_HITL');
      await expect(insertRoute('USER_HITL')).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it('has a matching PostgreSQL migration rebuilding the route key', () => {
    const pgSql = readFileSync(
      join(MIGRATIONS_DIR, 'postgres/004_cold_inbound.sql'),
      'utf8',
    );
    expect(pgSql).toContain('user_pin_hash');
    expect(pgSql).toContain('failed_pin_attempts');
    expect(pgSql).toContain('route_role');
    expect(pgSql).toContain('caller_id_routes_pkey');
    expect(pgSql).toContain('COUNTERPARTY');
  });
});
