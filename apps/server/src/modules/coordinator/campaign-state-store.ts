import {
  CallCheckpointSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import type { DbClient, DbTransaction } from "../../infra/db/client.js";
import type {
  CampaignRepo,
  CampaignRow,
} from "../../infra/db/repositories/campaign.repo.js";
import type { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import {
  CampaignNotFoundError,
  InvalidTransitionError,
} from "../../infra/errors.js";

export interface CampaignStateStoreDeps {
  readonly db: DbClient;
  readonly campaignRepo: CampaignRepo;
  readonly checkpointRepo: CheckpointRepo;
}

const VerifiedFactsSchema = SharedBlackboardSchema.shape.verified_user_facts;

export class CampaignStateStore {
  private readonly deps: CampaignStateStoreDeps;

  public constructor(deps: CampaignStateStoreDeps) {
    this.deps = deps;
  }

  public async requireCampaignRow(
    tx: DbTransaction,
    campaignId: string,
  ): Promise<CampaignRow> {
    const row = await this.deps.campaignRepo.findById(tx, campaignId);
    if (row === null) {
      throw new CampaignNotFoundError(campaignId);
    }
    return row;
  }

  public authoritativeVerifiedFacts(
    row: CampaignRow,
    blackboard: SharedBlackboard,
  ): Record<string, unknown> {
    const stored = VerifiedFactsSchema.parse(JSON.parse(row.verified_user_facts_json));
    return Object.keys(stored).length > 0 ? stored : { ...blackboard.verified_user_facts };
  }

  public async nextAttemptCount(targetCallId: string): Promise<number> {
    return this.deps.db.transaction(async (tx) => {
      const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
      if (row === null) {
        throw new InvalidTransitionError(`Unknown target_call_id ${targetCallId}`);
      }
      const checkpoint = CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json));
      return checkpoint.attempt_count + 1;
    });
  }
}
