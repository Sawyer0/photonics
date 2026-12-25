import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infra/db/migrator.js';
import { SqliteClient } from '../../src/infra/db/sqlite-client.js';

describe('017_desk_join_cleanup migration', () => {
  it('drops dispatcher handoff/endpoint columns and creates checkin_rounds on SQLite', async () => {
    const db = new SqliteClient(':memory:');
    await runMigrations(db);
    try {
      const handoff = await db.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='dispatcher_handoffs'",
      );
      expect(handoff).toHaveLength(0);

      const dispatcherCols = await db.query<{ name: string }>('PRAGMA table_info(dispatchers)');
      const names = dispatcherCols.map((r) => r.name);
      expect(names).not.toContain('desk_endpoint_id');
      expect(names).not.toContain('cell_endpoint_id');

      const queueCols = await db.query<{ name: string }>('PRAGMA table_info(escalation_queue)');
      const qNames = queueCols.map((r) => r.name);
      expect(qNames.length).toBeGreaterThan(0);
      expect(qNames).not.toContain('timeout_count');
      expect(qNames).not.toContain('target_dispatcher_id');

      const msgCols = await db.query<{ name: string }>('PRAGMA table_info(desk_messages)');
      expect(msgCols.map((r) => r.name)).not.toContain('relay_outcome');

      const rounds = await db.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='checkin_rounds'",
      );
      expect(rounds).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
