import type { FreightMilestone, SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { EventBus } from '../coordinator/event-bus.js';
import type { CoordinatorPort } from './tool-executor.js';
import type { VoiceSession } from './voice-session.js';

export const DEFAULT_SILENCE_TIMEOUT_MS = 8000;

export interface CallActorOptions {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly targetName: string;
  readonly goal: string;
  readonly hardConstraints: readonly string[];
  readonly disclosureText: string;
  readonly sttHints: readonly string[];
  readonly initialBlackboard: SharedBlackboard;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly logger: Logger;
  readonly coordinator: CoordinatorPort;
  readonly session: VoiceSession;
  readonly silenceTimeoutMs?: number;
  readonly eventBus?: EventBus;
  readonly callerIdE164?: string;
  readonly collectContactDetails?: boolean;
  /** Enables the deterministic pre-LLM freight exception gate. */
  readonly enableFreightExceptionGate?: boolean;
  /** Freight milestone script injected into Zone 1. */
  readonly milestone?: FreightMilestone;
}
