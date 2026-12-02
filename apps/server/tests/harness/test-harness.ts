import { FakeClock } from "../../src/infra/clock.js";
import type { DbClient } from "../../src/infra/db/client.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { CampaignRepo } from "../../src/infra/db/repositories/campaign.repo.js";
import { CheckpointRepo } from "../../src/infra/db/repositories/checkpoint.repo.js";
import { EventLogRepo } from "../../src/infra/db/repositories/event-log.repo.js";
import { TimerRepo } from "../../src/infra/db/repositories/timer.repo.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { createLogger, type Logger } from "../../src/infra/logger.js";
import { CampaignMailbox } from "../../src/modules/coordinator/campaign-mailbox.js";
import { EventBus } from "../../src/modules/coordinator/event-bus.js";
import { StateReplayer } from "../../src/modules/coordinator/state-replayer.js";
import { SwarmCoordinator } from "../../src/modules/coordinator/swarm-coordinator.js";
import { MockLlmGateway } from "./mock-llm-gateway.js";
import { MockTwilioGateway } from "./mock-twilio-gateway.js";

export interface TestHarness {
  readonly db: DbClient;
  readonly clock: FakeClock;
  readonly logger: Logger;
  readonly eventBus: EventBus;
  readonly twilio: MockTwilioGateway;
  readonly llm: MockLlmGateway;
  readonly coordinator: SwarmCoordinator;
  reinstantiateCoordinator(): SwarmCoordinator;
  close(): Promise<void>;
}

export async function createTestHarness(
  initialIso: string = "2026-12-02T12:00:00.000Z",
  lockLeaseSec: number = 45,
): Promise<TestHarness> {
  const db = new SqliteClient(":memory:");
  await runMigrations(db);

  const clock = new FakeClock(initialIso);
  const logger = createLogger("silent");
  const eventBus = new EventBus();
  const twilio = new MockTwilioGateway();
  const llm = new MockLlmGateway();

  const buildCoordinator = (): SwarmCoordinator =>
    new SwarmCoordinator({
      db,
      clock,
      logger,
      mailbox: new CampaignMailbox(),
      eventBus,
      campaignRepo: new CampaignRepo(),
      eventLogRepo: new EventLogRepo(),
      checkpointRepo: new CheckpointRepo(),
      timerRepo: new TimerRepo(),
      replayer: new StateReplayer(),
      lockLeaseSec,
    });

  return {
    db,
    clock,
    logger,
    eventBus,
    twilio,
    llm,
    coordinator: buildCoordinator(),
    reinstantiateCoordinator: buildCoordinator,
    close: async () => {
      await db.close();
    },
  };
}
