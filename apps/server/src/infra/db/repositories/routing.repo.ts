import type { DbTransaction } from "../client.js";

export type RouteKind = "voice" | "sms";
export type RouteRole = "USER_HITL" | "COUNTERPARTY";

export interface CallerIdRouteRow extends Record<string, unknown> {
  readonly twilio_number: string;
  readonly remote_endpoint: string;
  readonly route_role: RouteRole;
  readonly route_kind: RouteKind;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly expires_at: string;
  readonly created_at: string;
}

export interface UpsertRouteParams {
  readonly twilio_number: string;
  readonly remote_endpoint: string;
  readonly route_role?: RouteRole;
  readonly route_kind: RouteKind;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly expires_at: string;
  readonly created_at: string;
}

export class RoutingRepo {
  public async upsertRoute(tx: DbTransaction, row: UpsertRouteParams): Promise<void> {
    await tx.execute(
      `INSERT INTO caller_id_routes (
        twilio_number, remote_endpoint, route_role, route_kind,
        campaign_id, target_call_id, expires_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (twilio_number, remote_endpoint, route_role, route_kind) DO UPDATE SET
        campaign_id = excluded.campaign_id,
        target_call_id = excluded.target_call_id,
        expires_at = excluded.expires_at`,
      [
        row.twilio_number,
        row.remote_endpoint,
        row.route_role ?? "COUNTERPARTY",
        row.route_kind,
        row.campaign_id,
        row.target_call_id,
        row.expires_at,
        row.created_at,
      ],
    );
  }

  public async findActiveRoute(
    tx: DbTransaction,
    twilioNumber: string,
    remoteEndpoint: string,
    routeKind: RouteKind,
    nowIso: string,
  ): Promise<CallerIdRouteRow | null> {
    const rows = await this.findActiveRoutes(
      tx,
      twilioNumber,
      remoteEndpoint,
      routeKind,
      nowIso,
    );
    return rows[0] ?? null;
  }

  /**
   * Returns every unexpired route for a caller/number/transport pair, with
   * `USER_HITL` routes ordered before `COUNTERPARTY` routes and newest first
   * within a role.
   */
  public async findActiveRoutes(
    tx: DbTransaction,
    twilioNumber: string,
    remoteEndpoint: string,
    routeKind: RouteKind,
    nowIso: string,
  ): Promise<readonly CallerIdRouteRow[]> {
    return tx.query<CallerIdRouteRow>(
      `SELECT * FROM caller_id_routes
       WHERE twilio_number = $1
         AND remote_endpoint = $2
         AND route_kind = $3
         AND expires_at > $4
       ORDER BY
         CASE route_role WHEN 'USER_HITL' THEN 0 ELSE 1 END,
         created_at DESC`,
      [twilioNumber, remoteEndpoint, routeKind, nowIso],
    );
  }

  public async findRoutesByTwilioNumber(
    tx: DbTransaction,
    twilioNumber: string,
    routeKind: RouteKind,
  ): Promise<readonly CallerIdRouteRow[]> {
    return tx.query<CallerIdRouteRow>(
      `SELECT * FROM caller_id_routes
       WHERE twilio_number = $1
         AND route_kind = $2
       ORDER BY created_at DESC`,
      [twilioNumber, routeKind],
    );
  }
}
