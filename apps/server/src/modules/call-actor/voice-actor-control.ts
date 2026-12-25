import type { NoteTakerBinding } from './note-taker-flow.js';

/**
 * Control surface shared by every actor a voice transport can drive. It keeps
 * socket-facing binders independent of any concrete actor implementation.
 */
export interface VoiceActorControl {
  tickTimers(): void;
  close(): void;
  onAmdHumanDetected(): void;
  /** Aborts in-flight TTS/LLM when AMD reports a machine. */
  onMachineDetected?(): void;
  enterNoteTakerMode?(binding: NoteTakerBinding): void;
  stopNoteTaker?(): Promise<void>;
}
