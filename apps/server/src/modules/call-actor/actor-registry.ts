import type { RelayActor } from './relay-actor.js';

export class ActorRegistry {
  private readonly actorsByCallId = new Map<string, RelayActor>();
  private readonly callIdBySessionId = new Map<string, string>();
  private readonly actorsBySessionId = new Map<string, RelayActor>();

  public register(targetCallId: string, actor: RelayActor): void {
    this.actorsByCallId.set(targetCallId, actor);
  }

  public registerSession(sessionId: string, actor: RelayActor): void {
    this.actorsBySessionId.set(sessionId, actor);
  }

  public bindSession(targetCallId: string, relaySessionId: string): void {
    this.callIdBySessionId.set(relaySessionId, targetCallId);
  }

  public getByCallId(targetCallId: string): RelayActor | undefined {
    return this.actorsByCallId.get(targetCallId);
  }

  public getBySessionId(relaySessionId: string): RelayActor | undefined {
    const direct = this.actorsBySessionId.get(relaySessionId);
    if (direct !== undefined) {
      return direct;
    }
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

  public removeSession(relaySessionId: string): void {
    this.actorsBySessionId.delete(relaySessionId);
  }

  public size(): number {
    return this.actorsByCallId.size + this.actorsBySessionId.size;
  }

  public listActors(): readonly RelayActor[] {
    return [...this.actorsByCallId.values(), ...this.actorsBySessionId.values()];
  }
}
