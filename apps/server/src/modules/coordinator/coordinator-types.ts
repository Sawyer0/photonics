import type {
  BestCandidate,
  CampaignSpec,
  CallStatus,
  CoordinatorEvent,
  CounterpartyType,
  ResumeAnchor,
  SharedBlackboard,
} from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { DbClient } from "../../infra/db/client.js";
import type { CampaignRepo } from "../../infra/db/repositories/campaign.repo.js";
import type { CheckpointRepo } from "../../infra/db/repositories/checkpoint.repo.js";
import type { EventLogRepo } from "../../infra/db/repositories/event-log.repo.js";
import type { TimerRepo } from "../../infra/db/repositories/timer.repo.js";
import type { RoutingRepo } from "../../infra/db/repositories/routing.repo.js";
import type { Logger } from "../../infra/logger.js";
import type { TwilioGateway } from "../../infra/twilio/twilio-gateway.js";
import type { PolicyGateService } from "../policy-gate/policy-gate.service.js";
import type { PluginRegistry } from "../plugins/plugin-registry.js";
import type { CommandProcessor } from "./command-processor.js";
import type { EventBus } from "./event-bus.js";
import type { StateReplayer } from "./state-replayer.js";

export interface SwarmCoordinatorDeps {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly commandProcessor: CommandProcessor;
  readonly eventBus: EventBus;
  readonly campaignRepo: CampaignRepo;
  readonly eventLogRepo: EventLogRepo;
  readonly checkpointRepo: CheckpointRepo;
  readonly timerRepo: TimerRepo;
  readonly routingRepo?: RoutingRepo;
  readonly replayer: StateReplayer;
  readonly lockLeaseSec: number;
  readonly campaignExpireSec?: number;
  readonly maxCallAttempts?: number;
  readonly retryBaseSec?: number;
  readonly twilioGateway?: TwilioGateway;
  readonly publicBaseUrl?: string;
  readonly twilioFromNumber?: string;
  readonly twilioNumberPool?: readonly string[];
  readonly policyGate?: PolicyGateService;
  readonly pluginRegistry?: PluginRegistry;
  readonly rankCandidates?: (candidates: readonly BestCandidate[]) => readonly BestCandidate[];
}

export interface ReportFactParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly facts: Readonly<Record<string, unknown>>;
  readonly confidence?: number;
  readonly counterpartyType?: CounterpartyType;
  readonly caveats?: readonly string[];
}

export interface RequestCommitLockParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly expectedBlackboardVersion: number;
}

export type RequestCommitLockResult =
  | {
      readonly granted: true;
      readonly lease_token: string;
      readonly expires_at: string;
      readonly blackboard: SharedBlackboard;
    }
  | {
      readonly granted: false;
      readonly blackboard: SharedBlackboard;
    };

export interface ConfirmCommitParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly leaseToken: string;
  readonly confirmationRef?: string;
}

export interface ScheduleCallbackParams {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly fireAtIso: string;
  readonly resumeAnchor?: ResumeAnchor;
  readonly reason: string;
}

export type { CallStatus, CampaignSpec, CoordinatorEvent };
