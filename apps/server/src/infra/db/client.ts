export type SqlDialect = "sqlite" | "postgres";

export type SqlParam = string | number | boolean | null;

export interface ExecuteResult {
  readonly rowCount: number;
}

export interface DbTransaction {
  readonly dialect: SqlDialect;
  query<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<readonly T[]>;
  execute(sql: string, params?: readonly SqlParam[]): Promise<ExecuteResult>;
}

export interface DbClient extends DbTransaction {
  transaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T>;
  execRaw(sql: string): Promise<void>;
  close(): Promise<void>;
}
