import { afterEach, describe, expect, it } from "vitest";
import type { DbClient, DbTransaction, ExecuteResult, SqlParam } from "../../src/infra/db/client.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

class RecordingPostgresClient implements DbClient {
  public readonly dialect = "postgres" as const;
  public readonly appliedVersions = new Set<string>();
  public readonly executedSql: string[] = [];

  public async transaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return fn(this);
  }

  public async query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): Promise<readonly T[]> {
    if (sql.includes("FROM schema_migrations WHERE version = $1")) {
      const version = String(params[0] ?? "");
      if (this.appliedVersions.has(version)) {
        return [{ version } as unknown as T];
      }
      return [];
    }
    return [];
  }

  public async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
    if (sql.includes("INSERT INTO schema_migrations")) {
      this.appliedVersions.add(String(params[0] ?? ""));
    } else {
      this.executedSql.push(sql);
    }
    return { rowCount: 1 };
  }

  public async execRaw(sql: string): Promise<void> {
    this.executedSql.push(sql);
  }

  public async close(): Promise<void> {}
}

describe("Durable Coordination Migrations (SQLite & PostgreSQL)", () => {
  let sqliteDb: SqliteClient | null = null;

  afterEach(async () => {
    if (sqliteDb) {
      await sqliteDb.close();
      sqliteDb = null;
    }
  });

  it("applies 002_durable_coordination.sql on SQLite and is idempotent", async () => {
    sqliteDb = new SqliteClient(":memory:");
    await runMigrations(sqliteDb);
    await runMigrations(sqliteDb);

    const tables = await sqliteDb.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain("campaign_commands");
    expect(tableNames).toContain("campaign_leases");
    expect(tableNames).toContain("effect_outbox");

    const timerCols = await sqliteDb.query<{ name: string }>(
      "PRAGMA table_info(scheduled_timers)",
    );
    const timerColNames = timerCols.map((c) => c.name);
    expect(timerColNames).toContain("claim_token");
    expect(timerColNames).toContain("claim_expires_at");

    const campaignCols = await sqliteDb.query<{ name: string }>(
      "PRAGMA table_info(campaigns)",
    );
    const campaignColNames = campaignCols.map((c) => c.name);
    expect(campaignColNames).toContain("active_hitl_call_sid");
    expect(campaignColNames).toContain("hitl_dial_lease_token");
    expect(campaignColNames).toContain("hitl_dial_expires_at");
  });

  it("applies 001_init.sql and 002_durable_coordination.sql on PostgreSQL", async () => {
    const pgDb = new RecordingPostgresClient();
    await runMigrations(pgDb);
    await runMigrations(pgDb);

    expect(pgDb.appliedVersions.has("001_init.sql")).toBe(true);
    expect(pgDb.appliedVersions.has("002_durable_coordination.sql")).toBe(true);

    const migrationSql = pgDb.executedSql.find((s) =>
      s.includes("CREATE TABLE IF NOT EXISTS campaign_commands"),
    );
    expect(migrationSql).toBeDefined();
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS campaign_leases");
    expect(migrationSql).toContain("CREATE TABLE IF NOT EXISTS effect_outbox");
    expect(migrationSql).toContain("ALTER TABLE scheduled_timers ADD COLUMN claim_token");
    expect(migrationSql).toContain("ALTER TABLE campaigns ADD COLUMN active_hitl_call_sid");
  });
});
