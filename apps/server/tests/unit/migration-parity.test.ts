import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertMigrationManifest,
  listSqlMigrations,
  MIGRATION_MANIFEST_NAME,
} from '../../src/infra/db/migration-parity.js';

function writeFile(root: string, relativePath: string, content = '-- test\n'): void {
  const full = join(root, relativePath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

describe('assertMigrationManifest', () => {
  const roots: string[] = [];

  afterEach(() => {
    while (roots.length > 0) {
      const root = roots.pop();
      if (root !== undefined) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  function createRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'migration-manifest-'));
    roots.push(root);
    return root;
  }

  function writeManifest(root: string, files: readonly string[]): void {
    writeFile(
      root,
      MIGRATION_MANIFEST_NAME,
      `${JSON.stringify({ files }, null, 2)}\n`,
    );
  }

  it('fails when the deployed directory is missing a manifest entry', () => {
    const root = createRoot();
    writeFile(root, 'sqlite/001_init.sql');
    writeManifest(root, ['sqlite/001_init.sql', 'sqlite/002_next.sql']);

    expect(() => assertMigrationManifest(root, { requireManifest: true })).toThrow(
      /002_next\.sql/u,
    );
  });

  it('fails when the deployed directory has a SQL file the manifest does not list', () => {
    const root = createRoot();
    writeFile(root, 'sqlite/001_init.sql');
    writeFile(root, 'sqlite/999_hand_copied.sql');
    writeManifest(root, ['sqlite/001_init.sql']);

    expect(() => assertMigrationManifest(root, { requireManifest: true })).toThrow(
      /999_hand_copied\.sql/u,
    );
  });

  it('passes when every manifest entry exists', () => {
    const root = createRoot();
    writeFile(root, 'sqlite/001_init.sql');
    writeFile(root, 'postgres/001_init.sql');
    writeManifest(root, ['sqlite/001_init.sql', 'postgres/001_init.sql']);

    expect(() =>
      assertMigrationManifest(root, { requireManifest: true }),
    ).not.toThrow();
  });

  it('requires a manifest for a built artifact but not for source runs', () => {
    const root = createRoot();
    writeFile(root, 'sqlite/001_init.sql');

    expect(() => assertMigrationManifest(root, { requireManifest: true })).toThrow(
      new RegExp(MIGRATION_MANIFEST_NAME, 'u'),
    );
    expect(() =>
      assertMigrationManifest(root, { requireManifest: false }),
    ).not.toThrow();
  });

  it('rejects a malformed manifest and ignores non-SQL files', () => {
    const root = createRoot();
    writeFile(root, 'sqlite/001_init.sql');
    writeFile(root, 'sqlite/notes.txt', 'not a migration');
    writeFile(root, MIGRATION_MANIFEST_NAME, '{"files":"not-an-array"}');

    expect(listSqlMigrations(root)).toEqual(['sqlite/001_init.sql']);
    expect(() => assertMigrationManifest(root, { requireManifest: true })).toThrow(
      /Invalid migration manifest/u,
    );
  });
});
