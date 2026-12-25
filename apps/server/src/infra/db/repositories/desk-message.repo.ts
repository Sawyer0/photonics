import { DeskMessageAuthorSchema } from "@swarm-voice/contracts";
import { z } from "zod";
import type { DbTransaction } from "../client.js";

const DeskMessageRowSchema = z.object({
  id: z.string(),
  queue_item_id: z.string(),
  author: DeskMessageAuthorSchema,
  body: z.string(),
  created_at: z.string(),
});

export interface DeskMessageRecord {
  readonly id: string;
  readonly queue_item_id: string;
  readonly author: "AGENT" | "DISPATCHER";
  readonly body: string;
  readonly created_at: string;
}

function toMessage(row: Record<string, unknown>): DeskMessageRecord {
  return DeskMessageRowSchema.parse(row);
}

/** Append-only decision record for one queue item. */
export class DeskMessageRepo {
  public async append(
    tx: DbTransaction,
    params: {
      readonly id: string;
      readonly queueItemId: string;
      readonly author: "AGENT" | "DISPATCHER";
      readonly body: string;
      readonly nowIso: string;
    },
  ): Promise<void> {
    await tx.execute(
      `INSERT INTO desk_messages (
         id, queue_item_id, author, body, created_at
       ) VALUES ($1, $2, $3, $4, $5)`,
      [
        params.id,
        params.queueItemId,
        params.author,
        params.body,
        params.nowIso,
      ],
    );
  }

  public async listByItem(
    tx: DbTransaction,
    queueItemId: string,
  ): Promise<readonly DeskMessageRecord[]> {
    const rows = await tx.query<Record<string, unknown>>(
      `SELECT * FROM desk_messages
       WHERE queue_item_id = $1
       ORDER BY created_at ASC, id ASC`,
      [queueItemId],
    );
    return rows.map(toMessage);
  }
}
