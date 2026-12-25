import { FreightMilestoneSchema } from '@swarm-voice/contracts';
import { z } from 'zod';
import type { DbTransaction } from '../client.js';

const CheckinRoundRowSchema = z.object({
  id: z.string(),
  campaign_id: z.string(),
  milestone: FreightMilestoneSchema,
  created_at: z.string(),
});

export interface CheckinRoundRecord {
  readonly id: string;
  readonly campaign_id: string;
  readonly milestone: 'pre_pickup' | 'at_pickup' | 'in_transit' | 'at_delivery';
  readonly created_at: string;
}

function toRecord(row: Record<string, unknown>): CheckinRoundRecord {
  return CheckinRoundRowSchema.parse(row);
}

export interface InsertCheckinRoundParams {
  readonly id: string;
  readonly campaignId: string;
  readonly milestone: 'pre_pickup' | 'at_pickup' | 'in_transit' | 'at_delivery';
  readonly createdAt: string;
}

export class CheckinRoundRepo {
  public async insert(
    tx: DbTransaction,
    params: InsertCheckinRoundParams,
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO checkin_rounds (id, campaign_id, milestone, created_at)
       VALUES ($1, $2, $3, $4)`,
      [params.id, params.campaignId, params.milestone, params.createdAt],
    );
  }

  public async findLatest(tx: DbTransaction): Promise<CheckinRoundRecord | null> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM checkin_rounds ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }
}
