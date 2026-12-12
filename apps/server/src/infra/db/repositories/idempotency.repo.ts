import type { DbTransaction } from "../client.js";

export class IdempotencyRepo {
  public async tryClaim(
    tx: DbTransaction,
    idempotencyKey: string,
    source: string,
    createdAtIso: string,
  ): Promise<boolean> {
    const result = await tx.execute(
      `INSERT INTO webhook_idempotency (idempotency_key, source, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [idempotencyKey, source, createdAtIso],
    );
    return result.rowCount > 0;
  }

  /**
   * Releases a claim whose side effect never happened, so a retry can claim it
   * again. Never call this after a successful side effect.
   */
  public async release(
    tx: DbTransaction,
    idempotencyKey: string,
  ): Promise<boolean> {
    const result = await tx.execute(
      `DELETE FROM webhook_idempotency WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    return result.rowCount > 0;
  }
}
