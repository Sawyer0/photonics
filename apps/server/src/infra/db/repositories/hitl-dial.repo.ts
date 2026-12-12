import type { DbTransaction } from '../client.js';

export interface UserEndpointLeaseRow extends Record<string, unknown> {
  readonly user_endpoint: string;
  readonly escalation_id: string;
  readonly campaign_id: string;
  readonly expires_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface WhisperContextRow extends Record<string, unknown> {
  readonly escalation_id: string;
  readonly campaign_id: string;
  readonly target_call_id: string;
  readonly conference_sid: string;
  readonly business_call_sid: string;
  readonly user_endpoint: string;
  readonly driver_name: string;
  readonly load_id: string | null;
  readonly reason: string;
  readonly user_call_sid: string | null;
  readonly sms_fallback: boolean | number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ClaimUserEndpointLeaseParams {
  readonly userEndpoint: string;
  readonly escalationId: string;
  readonly campaignId: string;
  readonly expiresAt: string;
  readonly nowIso: string;
}

export interface SaveWhisperContextParams {
  readonly escalationId: string;
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
  readonly userEndpoint: string;
  readonly driverName: string;
  readonly loadId?: string;
  readonly reason: string;
  readonly smsFallback: boolean;
  readonly nowIso: string;
}

/** Durable state for the global owner-dial mutex and broker whisper context. */
export class HitlDialRepo {
  public async claimUserEndpointLease(
    tx: DbTransaction,
    params: ClaimUserEndpointLeaseParams,
  ): Promise<boolean> {
    const res = await tx.execute(
      `INSERT INTO user_endpoint_dial_leases (
        user_endpoint, escalation_id, campaign_id, expires_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $5)
      ON CONFLICT (user_endpoint) DO UPDATE SET
        escalation_id = excluded.escalation_id,
        campaign_id = excluded.campaign_id,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
      WHERE user_endpoint_dial_leases.expires_at <= $5`,
      [
        params.userEndpoint,
        params.escalationId,
        params.campaignId,
        params.expiresAt,
        params.nowIso,
      ],
    );
    return res.rowCount > 0;
  }

  public async releaseUserEndpointLease(
    tx: DbTransaction,
    params: {
      readonly userEndpoint: string;
      readonly escalationId: string;
    },
  ): Promise<boolean> {
    const res = await tx.execute(
      `DELETE FROM user_endpoint_dial_leases
       WHERE user_endpoint = $1 AND escalation_id = $2`,
      [params.userEndpoint, params.escalationId],
    );
    return res.rowCount > 0;
  }

  public async releaseUserEndpointLeaseByCampaign(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<void> {
    await tx.execute(
      'DELETE FROM user_endpoint_dial_leases WHERE campaign_id = $1',
      [campaignId],
    );
  }

  public async saveWhisperContext(
    tx: DbTransaction,
    params: SaveWhisperContextParams,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO hitl_whisper_context (
        escalation_id, campaign_id, target_call_id, conference_sid,
        business_call_sid, user_endpoint, driver_name, load_id, reason,
        user_call_sid, sms_fallback, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, $11, $11)
      ON CONFLICT (escalation_id) DO UPDATE SET
        campaign_id = excluded.campaign_id,
        target_call_id = excluded.target_call_id,
        conference_sid = excluded.conference_sid,
        business_call_sid = excluded.business_call_sid,
        user_endpoint = excluded.user_endpoint,
        driver_name = excluded.driver_name,
        load_id = excluded.load_id,
        reason = excluded.reason,
        sms_fallback = excluded.sms_fallback,
        updated_at = excluded.updated_at`,
      [
        params.escalationId,
        params.campaignId,
        params.targetCallId,
        params.conferenceSid,
        params.businessCallSid,
        params.userEndpoint,
        params.driverName,
        params.loadId ?? null,
        params.reason,
        params.smsFallback,
        params.nowIso,
      ],
    );
  }

  public async attachWhisperUserCallSid(
    tx: DbTransaction,
    params: {
      readonly escalationId: string;
      readonly callSid: string;
      readonly nowIso: string;
    },
  ): Promise<void> {
    await tx.execute(
      `UPDATE hitl_whisper_context
       SET user_call_sid = $1, updated_at = $2
       WHERE escalation_id = $3`,
      [params.callSid, params.nowIso, params.escalationId],
    );
  }

  public async findWhisperContext(
    tx: DbTransaction,
    escalationId: string,
  ): Promise<WhisperContextRow | null> {
    const rows = await tx.query<WhisperContextRow>(
      'SELECT * FROM hitl_whisper_context WHERE escalation_id = $1',
      [escalationId],
    );
    return rows[0] ?? null;
  }

  public async deleteWhisperContext(
    tx: DbTransaction,
    escalationId: string,
  ): Promise<void> {
    await tx.execute(
      'DELETE FROM hitl_whisper_context WHERE escalation_id = $1',
      [escalationId],
    );
  }
}
