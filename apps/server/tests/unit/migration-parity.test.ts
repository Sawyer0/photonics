import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertMigrationParity,
  listSqlMigrations,
} from '../../src/infra/db/migration-parity.js';

function writeMigration(root: string, relativePath: string): void {
  const full = join(root, relativePath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, '-- test migration\n');
}

describe('assertMigrationParity', () => {
  const roots: string[] = [];

  afterEach(() => {
    while (roots.length > 0) {
      const root = roots.pop();
      if (root !== undefined) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  function createRoots(): { source: string; active: string } {
    const root = mkdtempSync(join(tmpdir(), 'migration-parity-'));
    roots.push(root);
    return { source: join(root, 'src'), active: join(root, 'dist') };
  }

  it('fails when dist is missing a migration that exists in src', () => {
    const { source, active } = createRoots();
    writeMigration(source, 'sqlite/001_init.sql');
    writeMigration(source, 'sqlite/002_next.sql');
    writeMigration(active, 'sqlite/001_init.sql');

    expect(() => assertMigrationParity(active, source)).toThrow(
      /002_next\.sql/u,
    );
  });

  it('passes when every source migration was copied', () => {
    const { source, active } = createRoots();
    writeMigration(source, 'sqlite/001_init.sql');
    writeMigration(source, 'postgres/001_init.sql');
    writeMigration(active, 'sqlite/001_init.sql');
    writeMigration(active, 'postgres/001_init.sql');

    expect(() => assertMigrationParity(active, source)).not.toThrow();
  });

  it('ignores non-SQL files and a missing source directory', () => {
    const { source, active } = createRoots();
    writeMigration(source, 'sqlite/001_init.sql');
    writeFileSync(join(source, 'sqlite/notes.txt'), 'not a migration');
    writeMigration(active, 'sqlite/001_init.sql');

    expect(listSqlMigrations(source)).toEqual(['sqlite/001_init.sql']);
    expect(() => assertMigrationParity(active, join(source, 'absent'))).not.toThrow();
  });
});
