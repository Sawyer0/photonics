import type { SharedBlackboard } from "@swarm-voice/contracts";
import type { CampaignEventStore } from "./campaign-event-store.js";
import type { CampaignStateStore } from "./campaign-state-store.js";
import type {
  ScheduleCallbackParams,
  SwarmCoordinatorDeps,
} from "./coordinator-types.js";
import {
  CallTerminalCoordinator,
  type EndCallInput,
} from "./call-terminal-coordinator.js";
import {
  RemoteHoldCoordinator,
  type EnterRemoteHoldParams,
} from "./remote-hold-coordinator.js";

export type { EndCallInput, EnterRemoteHoldParams };

export interface RemoteHoldState {
  readonly blackboard: SharedBlackboard;
}

type CallLifecycleCoordinatorDeps = Pick<
  SwarmCoordinatorDeps,
  | "db"
  | "clock"
  | "commandProcessor"
  | "checkpointRepo"
  | "timerRepo"
  | "eventBus"
> & {
  readonly campaignEventStore: CampaignEventStore;
  readonly campaignStateStore: CampaignStateStore;
  readonly maxCallAttempts: number;
  readonly retryBaseSec?: number;
  readonly scheduleCallback: (
    params: ScheduleCallbackParams,
  ) => Promise<SharedBlackboard>;
};

export class CallLifecycleCoordinator {
  private readonly terminal: CallTerminalCoordinator;
  private readonly remoteHold: RemoteHoldCoordinator;

  public constructor(deps: CallLifecycleCoordinatorDeps) {
    this.terminal = new CallTerminalCoordinator(deps);
    this.remoteHold = new RemoteHoldCoordinator(deps);
  }

  public async endCall(input: EndCallInput): Promise<void> {
    return this.terminal.endCall(input);
  }

  public async enterRemoteHold(
    params: EnterRemoteHoldParams,
  ): Promise<RemoteHoldState> {
    return this.remoteHold.enterRemoteHold(params);
  }

  public async resumeRemoteHold(
    campaignId: string,
    targetCallId: string,
  ): Promise<RemoteHoldState> {
    return this.remoteHold.resumeRemoteHold(campaignId, targetCallId);
  }

  public async expireRemoteHold(
    campaignId: string,
    targetCallId: string,
  ): Promise<RemoteHoldState> {
    return this.remoteHold.expireRemoteHold(campaignId, targetCallId);
  }
}
