import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DbClient } from "./client.js";
import { assertMigrationManifest } from "./migration-parity.js";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(db: DbClient): Promise<void> {
  await db.execRaw(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );`,
  );

  const migrationsRoot = path.join(CURRENT_DIR, "migrations");
  // Source runs (vitest/tsx) have no build manifest; a built artifact must.
  const runningFromSource = fileURLToPath(import.meta.url).endsWith(".ts");
  assertMigrationManifest(migrationsRoot, {
    requireManifest: !runningFromSource,
  });
  const migrationsDir = path.join(migrationsRoot, db.dialect);
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await db.transaction(async (tx): Promise<void> => {
      const existing = await tx.query<{ version: string }>(
        "SELECT version FROM schema_migrations WHERE version = $1",
        [file],
      );
      if (existing.length > 0) {
        return;
      }
      if (tx.dialect === "sqlite") {
        await db.execRaw(sql);
      } else {
        await tx.execute(sql);
      }
      await tx.execute(
        "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
        [file, new Date().toISOString()],
      );
    });
  }
}
