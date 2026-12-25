import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { ActiveCheckinRoundResponseSchema } from '@swarm-voice/contracts';
import { CheckinRoundRepo } from '../../src/infra/db/repositories/checkin-round.repo.js';
import { createPostgresHarness, describePostgres } from '../harness/postgres-coordination-harness.js';

const harness = createPostgresHarness();
afterEach(async () => {
  await harness.cleanup();
});

describePostgres('checkin rounds (postgres)', () => {
  it('stores created_at as UTC ISO-8601 text parseable by contract schema', async () => {
    const db = await harness.connect();
    const repo = new CheckinRoundRepo();
    const nowIso = '2026-12-25T10:17:21.596Z';

    await db.transaction(async (tx) => {
      await repo.insert(tx, {
        id: 'round_1',
        campaignId: 'cmp_1',
        milestone: 'in_transit',
        createdAt: nowIso,
      });
    });

    const row = await db.transaction(async (tx) => repo.findLatest(tx));
    expect(row).not.toBeNull();
    if (!row) return;

    const parsed = ActiveCheckinRoundResponseSchema.safeParse({
      round: {
        id: row.id,
        campaign_id: row.campaign_id,
        milestone: row.milestone,
        created_at: row.created_at,
        targets: [],
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('018 converts timestamp without time zone without shifting the hour', async () => {
    const db = await harness.connect();
    const migrationPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../src/infra/db/migrations/postgres/018_checkin_rounds_created_at_text.sql',
    );
    const migrationSql = fs.readFileSync(migrationPath, 'utf8');

    const createdAt = await db.transaction(async (tx) => {
      await tx.execute(`SET LOCAL TimeZone = 'America/New_York'`);
      await tx.execute(`ALTER TABLE checkin_rounds ALTER COLUMN created_at TYPE TIMESTAMP WITHOUT TIME ZONE USING created_at::timestamp`);
      await tx.execute(
        `INSERT INTO checkin_rounds (id, campaign_id, milestone, created_at) VALUES ($1, $2, $3, $4)`,
        ['round_tz', 'cmp_tz', 'in_transit', '2026-12-25 10:17:21.596'],
      );
      await tx.execute(migrationSql);
      const rows = await tx.query<{ created_at: string }>(
        `SELECT created_at FROM checkin_rounds WHERE id = $1`,
        ['round_tz'],
      );
      return rows[0]?.created_at;
    });

    expect(createdAt).toBe('2026-12-25T10:17:21.596Z');
  });
});
