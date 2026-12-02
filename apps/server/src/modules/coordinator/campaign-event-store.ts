import type { CoordinatorEvent } from "@swarm-voice/contracts";
import type { DbTransaction } from "../../infra/db/client.js";
import type { EventLogRepo } from "../../infra/db/repositories/event-log.repo.js";

export interface CampaignEventStoreDeps {
  readonly eventLogRepo: EventLogRepo;
}

export class CampaignEventStore {
  private readonly deps: CampaignEventStoreDeps;

  public constructor(deps: CampaignEventStoreDeps) {
    this.deps = deps;
  }

  public async nextSeq(tx: DbTransaction, campaignId: string): Promise<number> {
    return this.deps.eventLogRepo.nextSeq(tx, campaignId);
  }

  public async append(
    tx: DbTransaction,
    campaignId: string,
    seq: number,
    event: CoordinatorEvent,
  ): Promise<void> {
    await this.deps.eventLogRepo.append(tx, {
      campaign_id: campaignId,
      seq,
      event_type: event.type,
      payload_json: JSON.stringify(event),
      occurred_at: event.occurred_at,
    });
  }
}
