export interface RelayActor {
  handleFrame(raw: unknown): Promise<void>;
  getRelaySessionId(): string | undefined;
  tickTimers(): void;
  close(): void;
  onAmdHumanDetected(): void;
}
