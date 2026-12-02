import type { DbTransaction } from "../client.js";

export type RouteKind = "voice" | "sms";

export interface CallerIdRouteRow extends Record<string, unknown> {
  readonly twilio_number: string;
  readonly remote_endpoint: string;
  readonly route_kind: RouteKind;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly expires_at: string;
  readonly created_at: string;
}

export class RoutingRepo {
  public async upsertRoute(tx: DbTransaction, row: CallerIdRouteRow): Promise<void> {
    await tx.execute(
      `INSERT INTO caller_id_routes (
        twilio_number, remote_endpoint, route_kind,
        campaign_id, target_call_id, expires_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (twilio_number, remote_endpoint, route_kind) DO UPDATE SET
        campaign_id = excluded.campaign_id,
        target_call_id = excluded.target_call_id,
        expires_at = excluded.expires_at`,
      [
        row.twilio_number,
        row.remote_endpoint,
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
    const rows = await tx.query<CallerIdRouteRow>(
      `SELECT * FROM caller_id_routes
       WHERE twilio_number = $1
         AND remote_endpoint = $2
         AND route_kind = $3
         AND expires_at > $4
       ORDER BY created_at DESC
       LIMIT 1`,
      [twilioNumber, remoteEndpoint, routeKind, nowIso],
    );
    return rows[0] ?? null;
  }
}
