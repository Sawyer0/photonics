import type { EndpointKind } from "@swarm-voice/contracts";
import type { DbTransaction } from "../client.js";

export interface UserEndpointRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_key: string;
  readonly kind: EndpointKind;
  readonly address: string;
  readonly created_at: string;
}

export interface UpsertUserEndpointParams {
  readonly id: string;
  readonly userKey: string;
  readonly kind: EndpointKind;
  readonly address: string;
  readonly createdAt: string;
}

/** Single-dispatcher deployments register every endpoint under this key. */
export const OWNER_USER_KEY = "owner";

/** Reads and writes the dispatcher endpoints behind a caller identity. */
export class UserEndpointRepo {
  public async upsert(
    tx: DbTransaction,
    row: UpsertUserEndpointParams,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO user_endpoints (id, user_key, kind, address, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (address) DO UPDATE SET
         user_key = excluded.user_key,
         kind = excluded.kind`,
      [row.id, row.userKey, row.kind, row.address, row.createdAt],
    );
  }

  public async findByAddress(
    tx: DbTransaction,
    address: string,
  ): Promise<UserEndpointRow | null> {
    const rows = await tx.query<UserEndpointRow>(
      `SELECT id, user_key, kind, address, created_at
       FROM user_endpoints
       WHERE address = $1`,
      [address],
    );
    return rows[0] ?? null;
  }

  public async findById(
    tx: DbTransaction,
    id: string,
  ): Promise<UserEndpointRow | null> {
    const rows = await tx.query<UserEndpointRow>(
      `SELECT id, user_key, kind, address, created_at
       FROM user_endpoints
       WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  public async listByUserKey(
    tx: DbTransaction,
    userKey: string,
  ): Promise<readonly UserEndpointRow[]> {
    return tx.query<UserEndpointRow>(
      `SELECT id, user_key, kind, address, created_at
       FROM user_endpoints
       WHERE user_key = $1
       ORDER BY created_at ASC, address ASC`,
      [userKey],
    );
  }

  /**
   * The endpoint HITL dials for a user. An explicit preference wins; without
   * one, keep the legacy phone-first order (SMS fallback needs a phone).
   */
  public async findPrimaryByUserKey(
    tx: DbTransaction,
    userKey: string,
  ): Promise<UserEndpointRow | null> {
    const rows = await tx.query<UserEndpointRow>(
      `SELECT e.id, e.user_key, e.kind, e.address, e.created_at
       FROM user_endpoints e
       LEFT JOIN user_endpoint_preferences p
         ON p.user_key = e.user_key AND p.primary_endpoint_id = e.id
       WHERE e.user_key = $1
       ORDER BY CASE WHEN p.primary_endpoint_id IS NULL THEN 1 ELSE 0 END,
                CASE e.kind WHEN 'phone' THEN 0 ELSE 1 END,
                e.created_at ASC
       LIMIT 1`,
      [userKey],
    );
    return rows[0] ?? null;
  }

  /**
   * Records which endpoint a dispatcher wants dialed first. Returns false when
   * the endpoint does not belong to that user, so a typo cannot select another
   * dispatcher's phone.
   */
  public async setPrimaryEndpoint(
    tx: DbTransaction,
    params: { readonly userKey: string; readonly endpointId: string; readonly nowIso: string },
  ): Promise<boolean> {
    const owned = await tx.query<{ id: string }>(
      `SELECT id FROM user_endpoints WHERE id = $1 AND user_key = $2`,
      [params.endpointId, params.userKey],
    );
    if (owned.length === 0) {
      return false;
    }
    await tx.execute(
      `INSERT INTO user_endpoint_preferences (user_key, primary_endpoint_id, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_key) DO UPDATE SET
         primary_endpoint_id = excluded.primary_endpoint_id,
         updated_at = excluded.updated_at`,
      [params.userKey, params.endpointId, params.nowIso],
    );
    return true;
  }

  /** Drops the preference so the legacy phone-first order applies again. */
  public async clearPrimaryEndpoint(
    tx: DbTransaction,
    userKey: string,
  ): Promise<void> {
    await tx.execute(
      `DELETE FROM user_endpoint_preferences WHERE user_key = $1`,
      [userKey],
    );
  }

  /** The explicitly preferred endpoint id, or null when none is recorded. */
  public async findPrimaryEndpointId(
    tx: DbTransaction,
    userKey: string,
  ): Promise<string | null> {
    const rows = await tx.query<{ primary_endpoint_id: string }>(
      `SELECT primary_endpoint_id FROM user_endpoint_preferences WHERE user_key = $1`,
      [userKey],
    );
    return rows[0]?.primary_endpoint_id ?? null;
  }
}
