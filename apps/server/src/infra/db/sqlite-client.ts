import Database from "better-sqlite3";
import type { DbClient, DbTransaction, ExecuteResult, SqlDialect, SqlParam } from "./client.js";
import { SwarmEngineError } from "../errors.js";

class MissingSqlParameterError extends SwarmEngineError {
  public constructor(message: string) {
    super({ code: "CONFIG_ERROR", statusCode: 500, message });
  }
}

function translatePlaceholders(
  sql: string,
  params: readonly SqlParam[],
): { readonly text: string; readonly values: SqlParam[] } {
  const values: SqlParam[] = [];
  const text = sql.replace(/\$(\d+)/g, (_match: string, indexStr: string): string => {
    const idx = Number(indexStr) - 1;
    if (idx < 0 || idx >= params.length) {
      throw new MissingSqlParameterError(
        `Missing positional SQL parameter $${indexStr}: ` +
          `expected at least ${idx + 1} parameters, got ${params.length}`,
      );
    }
    const val = params[idx];
    values.push(val === undefined ? null : val);
    return "?";
  });
  return { text, values };
}

function toSqliteParam(val: SqlParam): string | number | null {
  if (typeof val === "boolean") {
    return val ? 1 : 0;
  }
  return val;
}

class SqliteTransaction implements DbTransaction {
  public readonly dialect: SqlDialect = "sqlite";

  public constructor(private readonly db: Database.Database) {}

  public async query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): Promise<readonly T[]> {
    const { text, values } = translatePlaceholders(sql, params);
    const stmt = this.db.prepare<unknown[], T>(text);
    return stmt.all(...values.map(toSqliteParam));
  }

  public async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
    const { text, values } = translatePlaceholders(sql, params);
    const stmt = this.db.prepare(text);
    const info = stmt.run(...values.map(toSqliteParam));
    return { rowCount: info.changes };
  }
}

export class SqliteClient implements DbClient {
  public readonly dialect: SqlDialect = "sqlite";
  private readonly db: Database.Database;
  private readonly txImpl: SqliteTransaction;
  private txQueue: Promise<void> = Promise.resolve();

  public constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.txImpl = new SqliteTransaction(this.db);
  }

  public async query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): Promise<readonly T[]> {
    return this.txImpl.query<T>(sql, params);
  }

  public async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
    return this.txImpl.execute(sql, params);
  }

  public async transaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(this.txImpl);
        this.db.exec("COMMIT");
        return result;
      } catch (error: unknown) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    };
    const result = this.txQueue.then(run, run);
    this.txQueue = result.then(
      (): void => undefined,
      (): void => undefined,
    );
    return result;
  }

  public async execRaw(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  public async close(): Promise<void> {
    this.db.close();
  }
}
