import { CampaignRepo } from '../infra/db/repositories/campaign.repo.js';
import { CheckpointRepo } from '../infra/db/repositories/checkpoint.repo.js';
import { CommandInboxRepo } from '../infra/db/repositories/command-inbox.repo.js';
import { EventLogRepo } from '../infra/db/repositories/event-log.repo.js';
import { RoutingRepo } from '../infra/db/repositories/routing.repo.js';
import { TimerRepo } from '../infra/db/repositories/timer.repo.js';
import { CommandProcessor } from '../modules/coordinator/command-processor.js';
import { StateReplayer } from '../modules/coordinator/state-replayer.js';
import {
  SwarmCoordinator,
  type SwarmCoordinatorDeps,
} from '../modules/coordinator/swarm-coordinator.js';

export type CoordinatorRuntimeOptions = Omit<
  SwarmCoordinatorDeps,
  | 'commandProcessor'
  | 'campaignRepo'
  | 'eventLogRepo'
  | 'checkpointRepo'
  | 'timerRepo'
  | 'routingRepo'
  | 'replayer'
>;

export interface CoordinatorRuntime {
  readonly coordinator: SwarmCoordinator;
  readonly timerRepo: TimerRepo;
  readonly commandProcessor: CommandProcessor;
}

export function createCoordinatorRuntime(
  options: CoordinatorRuntimeOptions,
): CoordinatorRuntime {
  const timerRepo = new TimerRepo();
  const commandProcessor = new CommandProcessor({
    db: options.db,
    clock: options.clock,
    inbox: new CommandInboxRepo(),
  });
  const coordinator = new SwarmCoordinator({
    ...options,
    commandProcessor,
    campaignRepo: new CampaignRepo(),
    eventLogRepo: new EventLogRepo(),
    checkpointRepo: new CheckpointRepo(),
    timerRepo,
    routingRepo: new RoutingRepo(),
    replayer: new StateReplayer(),
  });

  return { coordinator, timerRepo, commandProcessor };
}
