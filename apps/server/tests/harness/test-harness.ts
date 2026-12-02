import { FakeClock } from "../../src/infra/clock.js";
import type { DbClient } from "../../src/infra/db/client.js";
import { runMigrations } from "../../src/infra/db/migrator.js";
import { SqliteClient } from "../../src/infra/db/sqlite-client.js";
import { createLogger, type Logger } from "../../src/infra/logger.js";
import { createCoordinatorRuntime } from "../../src/bootstrap/coordinator-runtime.js";
import { EventBus } from "../../src/modules/coordinator/event-bus.js";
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
    createCoordinatorRuntime({
      db,
      clock,
      logger,
      eventBus,
      lockLeaseSec,
    }).coordinator;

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
