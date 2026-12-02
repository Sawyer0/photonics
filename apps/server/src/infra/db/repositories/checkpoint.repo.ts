import type { DbTransaction } from "../client.js";

export interface CallCheckpointRow extends Record<string, unknown> {
  readonly target_call_id: string;
  readonly campaign_id: string;
  readonly target_id: string;
  readonly target_name: string;
  readonly target_phone: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly twilio_call_sid: string | null;
  readonly conference_name: string | null;
  readonly counterparty_type: string | null;
  readonly checkpoint_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export class CheckpointRepo {
  public async upsert(tx: DbTransaction, row: CallCheckpointRow): Promise<void> {
    await tx.execute(
      `INSERT INTO call_checkpoints (
        target_call_id, campaign_id, target_id, target_name, target_phone,
        status, attempt_count, twilio_call_sid, conference_name, counterparty_type,
        checkpoint_json, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (target_call_id) DO UPDATE SET
        status = excluded.status,
        attempt_count = excluded.attempt_count,
        twilio_call_sid = excluded.twilio_call_sid,
        conference_name = excluded.conference_name,
        counterparty_type = excluded.counterparty_type,
        checkpoint_json = excluded.checkpoint_json,
        updated_at = excluded.updated_at`,
      [
        row.target_call_id,
        row.campaign_id,
        row.target_id,
        row.target_name,
        row.target_phone,
        row.status,
        row.attempt_count,
        row.twilio_call_sid,
        row.conference_name,
        row.counterparty_type,
        row.checkpoint_json,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  public async findById(
    tx: DbTransaction,
    targetCallId: string,
  ): Promise<CallCheckpointRow | null> {
    const rows = await tx.query<CallCheckpointRow>(
      "SELECT * FROM call_checkpoints WHERE target_call_id = $1",
      [targetCallId],
    );
    return rows[0] ?? null;
  }

  public async findByTwilioSid(
    tx: DbTransaction,
    twilioCallSid: string,
  ): Promise<CallCheckpointRow | null> {
    const rows = await tx.query<CallCheckpointRow>(
      "SELECT * FROM call_checkpoints WHERE twilio_call_sid = $1",
      [twilioCallSid],
    );
    return rows[0] ?? null;
  }

  public async listByCampaign(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<readonly CallCheckpointRow[]> {
    return tx.query<CallCheckpointRow>(
      "SELECT * FROM call_checkpoints WHERE campaign_id = $1 ORDER BY created_at ASC",
      [campaignId],
    );
  }
}
