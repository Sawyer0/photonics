import type { CoordinatorEvent } from "@swarm-voice/contracts";

export type CoordinatorEventListener = (event: CoordinatorEvent) => void;

export class EventBus {
  private readonly campaignListeners = new Map<string, Set<CoordinatorEventListener>>();
  private readonly globalListeners = new Set<CoordinatorEventListener>();

  public subscribe(campaignId: string, listener: CoordinatorEventListener): () => void {
    let set = this.campaignListeners.get(campaignId);
    if (set === undefined) {
      set = new Set<CoordinatorEventListener>();
      this.campaignListeners.set(campaignId, set);
    }
    set.add(listener);
    return () => {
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
  }
}
