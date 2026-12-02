import type { CoordinatorEvent, SharedBlackboard } from "@swarm-voice/contracts";
import type { EventBackplane } from "../../infra/pubsub/event-backplane.js";

export type CoordinatorEventListener = (event: CoordinatorEvent) => void;
export type BlackboardListener = (blackboard: SharedBlackboard) => void;

export class EventBus {
  private readonly campaignListeners = new Map<string, Set<CoordinatorEventListener>>();
  private readonly blackboardListeners = new Map<string, Set<BlackboardListener>>();
  private readonly globalListeners = new Set<CoordinatorEventListener>();
  private backplane: EventBackplane | null = null;

  public setBackplane(backplane: EventBackplane): void {
    this.backplane = backplane;
  }

  public subscribe(campaignId: string, listener: CoordinatorEventListener): () => void {
    let set = this.campaignListeners.get(campaignId);
    if (set === undefined) {
      set = new Set<CoordinatorEventListener>();
      this.campaignListeners.set(campaignId, set);
    }
    set.add(listener);
    const unsubscribeBackplane = this.backplane?.subscribe(campaignId, listener);
    return () => {
      unsubscribeBackplane?.();
      const current = this.campaignListeners.get(campaignId);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.campaignListeners.delete(campaignId);
      }
    };
  }

  public subscribeAll(listener: CoordinatorEventListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  public subscribeBlackboard(campaignId: string, listener: BlackboardListener): () => void {
    let set = this.blackboardListeners.get(campaignId);
    if (set === undefined) {
      set = new Set<BlackboardListener>();
      this.blackboardListeners.set(campaignId, set);
    }
    set.add(listener);
    return () => {
      const current = this.blackboardListeners.get(campaignId);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.blackboardListeners.delete(campaignId);
      }
    };
  }

  public publishBlackboard(blackboard: SharedBlackboard): void {
    const specific = this.blackboardListeners.get(blackboard.campaign_id);
    if (specific !== undefined) {
      for (const listener of specific) {
        listener(blackboard);
      }
    }
  }

  public publish(event: CoordinatorEvent): void {
    const specific = this.campaignListeners.get(event.campaign_id);
    if (specific !== undefined) {
      for (const listener of specific) {
        listener(event);
      }
    }
    for (const listener of this.globalListeners) {
      listener(event);
    }
    if (this.backplane !== null) {
      void this.backplane.publish(event.campaign_id, event);
    }
  }
}
