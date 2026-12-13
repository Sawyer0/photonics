import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ConfigError } from "../errors.js";

export const MIGRATION_MANIFEST_NAME = "migrations.manifest.json";

const MigrationManifestSchema = z.object({
  files: z.array(z.string().min(1)),
});

export type MigrationManifest = z.infer<typeof MigrationManifestSchema>;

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

/** Reads and validates the build-time manifest next to the migrations. */
export function readMigrationManifest(
  migrationsRoot: string,
): MigrationManifest | null {
  const manifestPath = path.join(migrationsRoot, MIGRATION_MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const rawText = fs.readFileSync(manifestPath, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (error: unknown) {
    throw new ConfigError(
      `Invalid migration manifest at ${manifestPath}: not valid JSON`,
      { error: error instanceof Error ? error.message : String(error) },
    );
  }
  const parsed = MigrationManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid migration manifest at ${manifestPath}`,
      { issues: parsed.error.issues },
    );
  }
  return parsed.data;
}

/**
 * Fails loudly when the deployed migrations are missing files recorded in the
 * build manifest. The manifest is generated from source during the build, so
 * this guard never resolves the source tree or assumes a dist/src layout.
 */
export function assertMigrationManifest(
  migrationsRoot: string,
  options: { readonly requireManifest: boolean },
): void {
  const manifest = readMigrationManifest(migrationsRoot);
  if (manifest === null) {
    if (options.requireManifest) {
      throw new ConfigError(
        `Missing ${MIGRATION_MANIFEST_NAME} in ${migrationsRoot}. ` +
          "Rebuild the server so the migration copy step runs.",
      );
    }
    return;
  }
  const presentList = listSqlMigrations(migrationsRoot);
  const present = new Set(presentList);
  const recorded = new Set(manifest.files);
  const missing = manifest.files.filter((file) => !present.has(file));
  const unexpected = presentList.filter((file) => !recorded.has(file));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new ConfigError(
      `Database migrations do not match ${MIGRATION_MANIFEST_NAME}: ` +
        `missing=[${missing.join(", ")}] unexpected=[${unexpected.join(", ")}]. ` +
        "Rebuild the server so the migration copy step runs.",
      { missing, unexpected },
    );
  }
}
