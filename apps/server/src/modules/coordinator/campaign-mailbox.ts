export class CampaignMailbox {
  private readonly queues = new Map<string, Promise<unknown>>();

  public enqueue<T>(campaignId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(campaignId) ?? Promise.resolve();
    const next = previous.then(
      () => task(),
      () => task(),
    );

    const tail = next.then(
      () => {
        if (this.queues.get(campaignId) === tail) {
          this.queues.delete(campaignId);
        }
      },
      () => {
        if (this.queues.get(campaignId) === tail) {
          this.queues.delete(campaignId);
        }
      },
    );

    this.queues.set(campaignId, tail);
    return next;
  }

  public activeQueueCount(): number {
    return this.queues.size;
  }
}
