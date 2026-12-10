export interface RelayActor {
  handleFrame(raw: unknown): Promise<void>;
  getRelaySessionId(): string | undefined;
  tickTimers(): void;
  close(): void;
  onAmdHumanDetected(): void;
  /** Aborts in-flight TTS/LLM when AMD reports a machine. */
  onMachineDetected?(): void;
}
