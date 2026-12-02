import {
  CallCheckpointSchema,
  CampaignSpecSchema,
  CoordinatorEventSchema,
  SharedBlackboardSchema,
  type CallCheckpoint,
  type CampaignSpec,
  type CoordinatorEvent,
  type SharedBlackboard,
} from "@swarm-voice/contracts";
import { CampaignNotFoundError } from "../../infra/errors.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type { ReplayedCampaignState } from "./state-replayer.js";

type CampaignQueriesDeps = Pick<
  SwarmCoordinatorDeps,
  "db" | "eventLogRepo" | "checkpointRepo" | "replayer"
> & {
  readonly campaignStateStore: CampaignStateStore;
};

export class CampaignQueries {
  private readonly deps: CampaignQueriesDeps;

  public constructor(deps: CampaignQueriesDeps) {
    this.deps = deps;
  }

  public async getBlackboard(campaignId: string): Promise<SharedBlackboard> {
    return this.deps.db.transaction(async (tx) => {
      const row = await this.deps.campaignStateStore.requireCampaignRow(
        tx,
        campaignId,
      );
      return SharedBlackboardSchema.parse(JSON.parse(row.blackboard_json));
    });
  }

  public async getCampaignSpec(campaignId: string): Promise<CampaignSpec> {
    return this.deps.db.transaction(async (tx) => {
      const row = await this.deps.campaignStateStore.requireCampaignRow(
        tx,
        campaignId,
      );
      return CampaignSpecSchema.parse(JSON.parse(row.spec_json));
    });
  }

  public async getCallCheckpoint(
    targetCallId: string,
  ): Promise<CallCheckpoint | undefined> {
    return this.deps.db.transaction(async (tx) => {
      const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
      return row === null
        ? undefined
        : CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json));
    });
  }

  public async listCallCheckpoints(
    campaignId: string,
  ): Promise<readonly CallCheckpoint[]> {
    return this.deps.db.transaction(async (tx) => {
      const rows = await this.deps.checkpointRepo.listByCampaign(
        tx,
        campaignId,
      );
      return rows.map((row) =>
        CallCheckpointSchema.parse(JSON.parse(row.checkpoint_json)),
      );
    });
  }

  public async listCampaignEvents(
    campaignId: string,
  ): Promise<readonly CoordinatorEvent[]> {
    return this.deps.db.transaction(async (tx) => {
      const rows = await this.deps.eventLogRepo.listByCampaign(tx, campaignId);
      return rows.map((row) =>
        CoordinatorEventSchema.parse(JSON.parse(row.payload_json)),
      );
    });
  }

  public async replayCampaign(
    campaignId: string,
  ): Promise<ReplayedCampaignState> {
    return this.deps.db.transaction(async (tx) => {
      const rows = await this.deps.eventLogRepo.listByCampaign(
        tx,
        campaignId,
        0,
      );
      if (rows.length === 0) {
        throw new CampaignNotFoundError(campaignId);
      }
      return this.deps.replayer.replay(rows);
    });
  }
}
