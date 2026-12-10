import pg from "pg";
import type { DbClient, DbTransaction, ExecuteResult, SqlDialect, SqlParam } from "./client.js";

function toPgParams(params: readonly SqlParam[]): unknown[] {
  return [...params];
}

class PostgresTransaction implements DbTransaction {
  public readonly dialect: SqlDialect = "postgres";

  public constructor(private readonly client: pg.PoolClient) {}

  public async query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): Promise<readonly T[]> {
    const result = await this.client.query<T>(sql, toPgParams(params));
    return result.rows;
  }

  public async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
    const result = await this.client.query(sql, toPgParams(params));
    return { rowCount: result.rowCount ?? 0 };
  }
}

// Keep timestamps as ISO strings: repository interfaces expect strings and
// node-postgres otherwise returns Date objects for TIMESTAMP/TIMESTAMPTZ.
pg.types.setTypeParser(1114, (value: string) => value);
pg.types.setTypeParser(1184, (value: string) => value);

export class PostgresClient implements DbClient {
  public readonly dialect: SqlDialect = "postgres";
  private readonly pool: pg.Pool;

  public constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString });
  }

  public async query<T extends Record<string, unknown>>(
    sql: string,
    params: readonly SqlParam[] = [],
  ): Promise<readonly T[]> {
    const result = await this.pool.query<T>(sql, toPgParams(params));
    return result.rows;
  }

  public async execute(sql: string, params: readonly SqlParam[] = []): Promise<ExecuteResult> {
    const result = await this.pool.query(sql, toPgParams(params));
    return { rowCount: result.rowCount ?? 0 };
  }

  public async transaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tx = new PostgresTransaction(client);
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (error: unknown) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async execRaw(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}
