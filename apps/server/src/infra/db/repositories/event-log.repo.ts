import type { DbTransaction } from "../client.js";

export interface CampaignEventRow extends Record<string, unknown> {
  readonly event_id?: number;
  readonly campaign_id: string;
  readonly seq: number;
  readonly event_type: string;
  readonly payload_json: string;
  readonly occurred_at: string;
}

export interface NewCampaignEventRow {
  readonly campaign_id: string;
  readonly seq: number;
  readonly event_type: string;
  readonly payload_json: string;
  readonly occurred_at: string;
}

export interface CampaignEventSeqRow extends Record<string, unknown> {
  readonly seq: number;
}

export class EventLogRepo {
  public async append(tx: DbTransaction, row: NewCampaignEventRow): Promise<void> {
    await tx.execute(
      `INSERT INTO campaign_events (campaign_id, seq, event_type, payload_json, occurred_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [row.campaign_id, row.seq, row.event_type, row.payload_json, row.occurred_at],
    );
  }

  public async nextSeq(tx: DbTransaction, campaignId: string): Promise<number> {
    if (tx.dialect === "postgres") {
      await tx.query(
        `SELECT campaign_id FROM campaigns WHERE campaign_id = $1 FOR UPDATE`,
        [campaignId],
      );
    }
    const rows = await tx.query<CampaignEventSeqRow>(
      `SELECT COALESCE(MAX(seq), 0) AS seq FROM campaign_events
       WHERE campaign_id = $1`,
      [campaignId],
    );
    return (rows[0]?.seq ?? 0) + 1;
  }

  public async listByCampaign(
    tx: DbTransaction,
    campaignId: string,
    fromSeq: number = 0,
  ): Promise<readonly CampaignEventRow[]> {
    return tx.query<CampaignEventRow>(
      `SELECT * FROM campaign_events
       WHERE campaign_id = $1 AND seq >= $2
       ORDER BY seq ASC`,
      [campaignId, fromSeq],
    );
  }
}
