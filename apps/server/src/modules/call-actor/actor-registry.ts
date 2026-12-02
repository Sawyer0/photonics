import type { CallActor } from './call-actor.js';

export class ActorRegistry {
  private readonly actorsByCallId = new Map<string, CallActor>();
  private readonly callIdBySessionId = new Map<string, string>();

  public register(targetCallId: string, actor: CallActor): void {
    this.actorsByCallId.set(targetCallId, actor);
  }

  public bindSession(targetCallId: string, relaySessionId: string): void {
    this.callIdBySessionId.set(relaySessionId, targetCallId);
  }

  public getByCallId(targetCallId: string): CallActor | undefined {
    return this.actorsByCallId.get(targetCallId);
  }

  public getBySessionId(relaySessionId: string): CallActor | undefined {
    const callId = this.callIdBySessionId.get(relaySessionId);
    if (callId === undefined) {
      return undefined;
    }
    return this.actorsByCallId.get(callId);
  }

  public remove(targetCallId: string): void {
    const actor = this.actorsByCallId.get(targetCallId);
    if (actor !== undefined) {
      const sessionId = actor.getRelaySessionId();
      if (sessionId !== undefined) {
        this.callIdBySessionId.delete(sessionId);
      }
      this.actorsByCallId.delete(targetCallId);
    }
  }

  public size(): number {
    return this.actorsByCallId.size;
  }

  public listActors(): readonly CallActor[] {
    return [...this.actorsByCallId.values()];
  }
}
