import type { CoordinatorEvent } from "@swarm-voice/contracts";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { SwarmCoordinatorDeps } from "./coordinator-types.js";

type EventAppenderDeps = Pick<
  SwarmCoordinatorDeps,
  "db" | "commandProcessor" | "eventBus"
>;

/** Appends an already-built coordinator event through the command queue. */
export class EventAppender {
  private readonly deps: EventAppenderDeps;
  private readonly campaignEventStore: CampaignEventStore;

  public constructor(
    deps: EventAppenderDeps,
    campaignEventStore: CampaignEventStore,
  ) {
    this.deps = deps;
    this.campaignEventStore = campaignEventStore;
  }

  public async emit(event: CoordinatorEvent): Promise<void> {
    await this.deps.commandProcessor.execute(
      {
        campaignId: event.campaign_id,
        commandType: "APPEND_COORDINATOR_EVENT",
        input: event,
      },
      async () => {
        await this.deps.db.transaction(async (tx) => {
          const seq = await this.campaignEventStore.nextSeq(
            tx,
            event.campaign_id,
          );
          await this.campaignEventStore.append(
            tx,
            event.campaign_id,
            seq,
            event,
          );
        });
        this.deps.eventBus.publish(event);
      },
    );
  }
}
