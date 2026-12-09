import { CallCheckpointSchema, type CoordinatorEvent } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import { toUtcIso } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import { SuppressionRepo } from "../../infra/db/repositories/suppression.repo.js";
import type { TimerRepo } from "../../infra/db/repositories/timer.repo.js";
import { InvalidTransitionError } from "../../infra/errors.js";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { CommandProcessor } from "./command-processor.js";
import type { EventBus } from "./event-bus.js";

export interface CallTerminalCoordinatorDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly commandProcessor: CommandProcessor;
  readonly checkpointRepo: CheckpointRepo;
  readonly timerRepo: TimerRepo;
  readonly campaignEventStore: CampaignEventStore;
  readonly eventBus: EventBus;
  readonly suppressionRepo?: SuppressionRepo;
}

export interface EndCallInput {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly outcome: "COMPLETED" | "DECLINED" | "UNREACHABLE" | "ABORTED";
  readonly summary: string;
  readonly optedOut?: boolean;
}

const OUTCOME_TO_STATUS = {
  COMPLETED: "COMPLETED",
  DECLINED: "DECLINED",
  UNREACHABLE: "FAILED",
  ABORTED: "ABORTED",
} as const;

export class CallTerminalCoordinator {
  private readonly deps: CallTerminalCoordinatorDeps;
  private readonly suppressionRepo: SuppressionRepo;

  public constructor(deps: CallTerminalCoordinatorDeps) {
    this.deps = deps;
    this.suppressionRepo = deps.suppressionRepo ?? new SuppressionRepo();
  }

  public async endCall(input: EndCallInput): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId: input.campaignId,
        commandType: "END_CALL",
        input,
      },
      async () => {
        const nowIso = toUtcIso(this.deps.clock.nowMs());
        const publishedEvents: CoordinatorEvent[] = [];
        await this.deps.db.transaction(async (tx) => {
          const row = await this.deps.checkpointRepo.findById(
            tx,
            input.targetCallId,
          );
          if (row === null) {
            throw new InvalidTransitionError(
              `Call checkpoint ${input.targetCallId} not found`,
              {
                campaign_id: input.campaignId,
                target_call_id: input.targetCallId,
              },
            );
          }

          const checkpoint = CallCheckpointSchema.parse(
            JSON.parse(row.checkpoint_json),
          );
          const nextStatus =
            input.optedOut === true ? "DECLINED" : OUTCOME_TO_STATUS[input.outcome];
          const nextCheckpoint = {
            ...checkpoint,
            status: nextStatus,
            callback_at: null,
            updated_at: nowIso,
          };

          await this.deps.checkpointRepo.upsert(tx, {
            ...row,
            status: nextStatus,
            checkpoint_json: JSON.stringify(nextCheckpoint),
            updated_at: nowIso,
          });

          await this.deps.timerRepo.cancelByCall(tx, input.targetCallId);

          let seq = await this.deps.campaignEventStore.nextSeq(
            tx,
            input.campaignId,
          );

          if (input.optedOut === true) {
            const optOutEvent: CoordinatorEvent = {
              type: "TARGET_OPTED_OUT",
              campaign_id: input.campaignId,
              target_call_id: input.targetCallId,
              target_phone: checkpoint.target_phone,
              reason: "VERBAL_OPT_OUT",
              occurred_at: nowIso,
            };
            await this.suppressionRepo.addSuppression(
              tx,
              checkpoint.target_phone,
              "VERBAL_OPT_OUT",
              nowIso,
              input.campaignId,
            );
            await this.deps.campaignEventStore.append(
              tx,
              input.campaignId,
              seq,
              optOutEvent,
            );
            publishedEvents.push(optOutEvent);
            seq += 1;
          }

          const checkpointEvent: CoordinatorEvent = {
            type: "CALL_CHECKPOINTED",
            campaign_id: input.campaignId,
            target_call_id: input.targetCallId,
            status: nextStatus,
            resume_anchor: nextCheckpoint.resume_anchor,
            occurred_at: nowIso,
          };
          await this.deps.campaignEventStore.append(
            tx,
            input.campaignId,
            seq,
            checkpointEvent,
          );
          publishedEvents.push(checkpointEvent);
        });

        for (const event of publishedEvents) {
          this.deps.eventBus.publish(event);
        }
      },
    );
  }
}
