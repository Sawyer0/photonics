#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(packageRoot, 'src/infra/db/migrations');
const distRoot = join(packageRoot, 'dist/infra/db/migrations');
const DIALECTS = ['sqlite', 'postgres'];

function listSqlFiles(root, prefix = '') {
  const entries = readdirSync(join(root, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const next = join(prefix, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSqlFiles(root, next));
    } else if (entry.name.endsWith('.sql')) {
      files.push(next);
    }
  }
  return files.sort();
}

// Remove first: a deleted or renamed migration must not linger in dist.
rmSync(distRoot, { recursive: true, force: true });

for (const dialect of DIALECTS) {
  const from = join(sourceRoot, dialect);
  if (!existsSync(from)) {
    throw new Error(`Missing source migrations directory: ${from}`);
  }
  for (const file of listSqlFiles(from)) {
    const destination = join(distRoot, dialect, file);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(from, file), destination);
  }
}

const source = listSqlFiles(sourceRoot);
const copied = listSqlFiles(distRoot);
const missing = source.filter((file) => !copied.includes(file));
const unexpected = copied.filter((file) => !source.includes(file));
if (missing.length > 0 || unexpected.length > 0) {
  throw new Error(
    'Migration copy mismatch: ' +
      `missing=[${missing.join(', ')}] unexpected=[${unexpected.join(', ')}]`,
  );
}

// The runtime guard checks dist against this manifest, so it never has to
// resolve the source tree or assume a dist/src layout.
writeFileSync(
  join(distRoot, 'migrations.manifest.json'),
  `${JSON.stringify({ files: source }, null, 2)}\n`,
);

console.log(
  `Copied ${String(copied.length)} migrations to ${relative(packageRoot, distRoot)}`,
);
