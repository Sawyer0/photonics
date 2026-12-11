import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(HERE, "../../src/infra/db/migrations");

describe("007_user_endpoints migration", () => {
  it("creates the user_endpoints table with unique addresses and typed kinds", async () => {
    const db = new SqliteClient(":memory:");
    await runMigrations(db);
    try {
      const columns = await db.query<{ name: string; pk: number }>(
        "PRAGMA table_info(user_endpoints)",
      );
      expect(columns.map((row) => row.name)).toEqual([
        "id",
        "user_key",
        "kind",
        "address",
        "created_at",
      ]);
      expect(columns.find((row) => row.name === "id")?.pk).toBe(1);

      await db.execute(
        `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
         VALUES ('ue_1', 'dispatcher_1', 'sip', 'sip:dispatcher@pbx.example.com',
                 '2026-12-02T12:00:00.000Z')`,
      );
      await expect(
        db.execute(
          `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
           VALUES ('ue_2', 'dispatcher_2', 'sip', 'sip:dispatcher@pbx.example.com',
                   '2026-12-02T12:00:00.000Z')`,
        ),
      ).rejects.toThrow();
      await expect(
        db.execute(
          `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
           VALUES ('ue_3', 'dispatcher_3', 'email', 'dispatcher@example.com',
                   '2026-12-02T12:00:00.000Z')`,
        ),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  });

  it("backfills owner phones from hitl_policy in the PostgreSQL migration", () => {
    const pgSql = readFileSync(
      join(MIGRATIONS_DIR, "postgres/007_user_endpoints.sql"),
      "utf8",
    );
    expect(pgSql).toContain("user_endpoints");
    expect(pgSql).toContain("{hitl_policy,user_phone}");
    expect(pgSql).toContain("ON CONFLICT (address) DO NOTHING");
  });
});
