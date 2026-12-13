import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "../errors.js";

function toPosix(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

/** All `.sql` files below `root`, as sorted POSIX-style relative paths. */
export function listSqlMigrations(root: string): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(
        ...listSqlMigrations(full).map((file) => toPosix(path.join(entry.name, file))),
      );
    } else if (entry.name.endsWith(".sql")) {
      files.push(entry.name);
    }
  }
  return files.sort();
}

/**
 * Fails loudly when the active (usually `dist`) migrations directory is
 * missing files that still exist in source. A stale dist would otherwise skip
 * migrations silently and boot against an incomplete schema.
 */
export function assertMigrationParity(
  activeDir: string,
  sourceDir: string,
): void {
  if (path.resolve(activeDir) === path.resolve(sourceDir)) {
    return;
  }
  if (!fs.existsSync(sourceDir)) {
    return;
  }
  const active = new Set(listSqlMigrations(activeDir));
  const missing = listSqlMigrations(sourceDir).filter((file) => !active.has(file));
  if (missing.length > 0) {
    throw new ConfigError(
      `Database migrations are missing from ${activeDir}: ${missing.join(", ")}. ` +
        "Rebuild the server so the migration copy step runs.",
      { missing },
    );
  }
}
