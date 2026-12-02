import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");
const CONTRACTS_SRC = join(REPO_ROOT, "packages/contracts/src");
const SERVER_SRC = join(REPO_ROOT, "apps/server/src");
const COORDINATOR_SRC = join(SERVER_SRC, "modules/coordinator");

const BANNED_FILENAME_TOKENS = [
  "util",
  "utils",
  "helper",
  "helpers",
  "common",
  "shared",
  "misc",
  "manager",
  "handler",
  "handlers",
];

function listTsFiles(dir: string): string[] {
  const results: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...listTsFiles(full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      results.push(full);
    }
  }
  return results;
}

function extractImports(content: string): string[] {
  const imports: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[^"']*from\s+)?["']([^"']+)["']/g;
  let match: RegExpExecArray | null = regex.exec(content);
  while (match !== null) {
    const spec = match[1];
    if (spec !== undefined) {
      imports.push(spec);
    }
    match = regex.exec(content);
  }
  return imports;
}

describe("import boundaries & engineering guardrails", () => {
  it("packages/contracts/src/ imports only zod and relative files", () => {
    const files = listTsFiles(CONTRACTS_SRC);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      if (file.includes("__tests__")) {
        continue;
      }
      const imports = extractImports(readFileSync(file, "utf8"));
      for (const spec of imports) {
        const allowed = spec === "zod" || spec.startsWith("./") || spec.startsWith("../");
        expect(allowed, `Disallowed import "${spec}" in ${file}`).toBe(true);
      }
    }
  });

  it("modules/call-actor/ never imports infra/db, pg, or better-sqlite3", () => {
    const files = listTsFiles(join(SERVER_SRC, "modules/call-actor"));
    for (const file of files) {
      const imports = extractImports(readFileSync(file, "utf8"));
      for (const spec of imports) {
        expect(spec).not.toContain("infra/db");
        expect(spec).not.toBe("pg");
        expect(spec).not.toBe("better-sqlite3");
      }
    }
  });

  it("modules/ never calls Date.now() or new Date()", () => {
    const files = listTsFiles(join(SERVER_SRC, "modules"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `Date.now() found in ${file}`).not.toMatch(/\bDate\.now\s*\(/);
      expect(content, `new Date() found in ${file}`).not.toMatch(/\bnew\s+Date\s*\(\s*\)/);
    }
  });

  it("only apps/server/src/config.ts reads process.env", () => {
    const files = listTsFiles(SERVER_SRC);
    for (const file of files) {
      if (file.endsWith("config.ts")) {
        continue;
      }
      const content = readFileSync(file, "utf8");
      expect(content, `process.env found in ${file}`).not.toMatch(/\bprocess\.env\b/);
    }
  });

  it("zero banned weasel-word tokens in filenames", () => {
    const files = [...listTsFiles(CONTRACTS_SRC), ...listTsFiles(SERVER_SRC)];
    for (const file of files) {
      const base = file.split("/").pop() ?? "";
      const stem = base.replace(/\.ts$/, "").toLowerCase();
      const parts = stem.split(/[-_.]/);
      for (const token of BANNED_FILENAME_TOKENS) {
        expect(parts, `Banned token "${token}" in filename ${file}`).not.toContain(token);
      }
    }
  });

  it("coordinator source files stay within the 300-line hard limit", () => {
    const files = listTsFiles(COORDINATOR_SRC);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      const lineCount =
        content.split(/\r?\n/).length - (content.endsWith("\n") ? 1 : 0);
      expect(
        lineCount,
        `Coordinator file exceeds 300 lines: ${file}`,
      ).toBeLessThanOrEqual(300);
    }
  });
});
