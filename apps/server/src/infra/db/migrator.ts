import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DbClient } from "./client.js";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(db: DbClient): Promise<void> {
  await db.execRaw(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );`,
  );

  const migrationsDir = path.join(CURRENT_DIR, "migrations", db.dialect);
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const existing = await db.query<{ version: string }>(
      "SELECT version FROM schema_migrations WHERE version = $1",
      [file],
    );
    if (existing.length > 0) {
      continue;
    }
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await db.execRaw(sql);
    await db.execute(
      "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
      [file, new Date().toISOString()],
    );
  }
}
