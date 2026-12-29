import {
  CallCheckpointSchema,
  type CallCheckpoint,
  type CampaignSpec,
  type CoordinatorEvent,
} from "@swarm-voice/contracts";
import { toUtcIso } from "../../infra/clock.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import { CampaignEventStore } from "./campaign-event-store.js";
import { CampaignStateStore } from "./campaign-state-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

export interface DialTargetsParams {
  readonly campaignId: string;
  readonly targets: CampaignSpec["targets"];
  readonly twilioGateway: NonNullable<SwarmCoordinatorDeps["twilioGateway"]>;
  readonly publicBaseUrl: string;
  readonly fromNumber: string;
  readonly expiresAtIso: string;
  readonly pluginId?: string;
}

type TargetDialerDeps = Pick<
  SwarmCoordinatorDeps,
  "db" | "clock" | "eventBus" | "checkpointRepo"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
};

export class TargetDialer {
  private readonly deps: TargetDialerDeps;

  public constructor(deps: TargetDialerDeps) {
    this.deps = deps;
  }

  public async dialTargetsInParallel(params: DialTargetsParams): Promise<void> {
    await Promise.all(
      params.targets.map(async (target) => {
        const targetCallId = `${params.campaignId}:${target.id}`;
        const conferenceName = `conf_${params.campaignId}_${target.id}`;
        const baseUrl = params.publicBaseUrl.replace(/\/+$/, "");
        const attemptCount =
          await this.deps.campaignStateStore.nextAttemptCount(targetCallId);
        const contextQuery =
          `?campaignId=${encodeURIComponent(params.campaignId)}` +
          `&targetCallId=${encodeURIComponent(targetCallId)}` +
          `&attemptCount=${attemptCount}` +
          `&expiresAtIso=${encodeURIComponent(params.expiresAtIso)}`;
        const statusCallbackUrl =
          `${baseUrl}/v1/webhooks/twilio/status${contextQuery}`;
        const amdStatusCallbackUrl =
          `${baseUrl}/v1/webhooks/twilio/amd${contextQuery}`;
        const isFreight = params.pluginId === "freight-swarm";
        const twimlUrl =
          `${baseUrl}/v1/webhooks/twilio/conference` +
          `?conferenceName=${encodeURIComponent(conferenceName)}` +
          `&campaignId=${encodeURIComponent(params.campaignId)}` +
          `&targetCallId=${encodeURIComponent(targetCallId)}`;
        const aiTwimlUrl =
          `${baseUrl}/v1/webhooks/twilio/ai-participant` +
          `?campaignId=${encodeURIComponent(params.campaignId)}` +
          `&targetCallId=${encodeURIComponent(targetCallId)}`;
        if (target.phone.startsWith("sim:")) {
          await this.recordDialResult(
            params.campaignId,
            targetCallId,
            `sim_${target.id}`,
            conferenceName,
          );
          return;
        }
        const isClientTarget = target.phone.startsWith("client:");
        const result = await params.twilioGateway.dialConferenceTarget({
          to: target.phone,
          from: params.fromNumber,
          conferenceName,
          statusCallbackUrl,
          twimlUrl,
          ...(isFreight && !isClientTarget
            ? {
                machineDetection: "Enable" as const,
                asyncAmd: true,
                asyncAmdStatusCallback: amdStatusCallbackUrl,
              }
            : {}),
        });        await this.recordDialResult(
          params.campaignId,
          targetCallId,
          result.callSid,
          conferenceName,
        );
        await params.twilioGateway.attachAiParticipant({
          conferenceName,
          from: params.fromNumber,
          twimlUrl: aiTwimlUrl,
          statusCallbackUrl,
        });
      }),
    );
  }

  private async recordDialResult(
    campaignId: string,
    targetCallId: string,
    callSid: string,
    conferenceName: string,
  ): Promise<void> {
    const nowIso = toUtcIso(this.deps.clock.nowMs());
    let event: CoordinatorEvent | null = null;
    await this.deps.db.transaction(async (tx) => {
      const row = await this.deps.checkpointRepo.findById(tx, targetCallId);
      if (row === null) {
        throw new InvalidTransitionError(
          `Unknown target_call_id ${targetCallId} for campaign ${campaignId}`,
        );
      }
      const checkpoint = CallCheckpointSchema.parse(
        JSON.parse(row.checkpoint_json),
      );
      const nextCheckpoint: CallCheckpoint = {
        ...checkpoint,
        status: "DIALING",
        attempt_count: checkpoint.attempt_count + 1,
        updated_at: nowIso,
      };
      await this.deps.checkpointRepo.upsert(tx, {
        ...row,
        status: "DIALING",
        attempt_count: nextCheckpoint.attempt_count,
        twilio_call_sid: callSid,
        conference_name: conferenceName,
        checkpoint_json: JSON.stringify(nextCheckpoint),
        updated_at: nowIso,
      });
      event = {
        type: "CALL_CHECKPOINTED",
        campaign_id: campaignId,
        target_call_id: targetCallId,
        status: "DIALING",
        resume_anchor: nextCheckpoint.resume_anchor,
        occurred_at: nowIso,
      };
      await this.deps.campaignEventStore.append(
        tx,
        campaignId,
        await this.deps.campaignEventStore.nextSeq(tx, campaignId),
        event,
      );
    });
    if (event !== null) {
      this.deps.eventBus.publish(event);
    }
  }
}
