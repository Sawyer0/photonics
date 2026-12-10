import type { Clock } from '../../infra/clock.js';
import type { RelayOutgoingFrame } from './relay-protocol.js';
import type { SilenceWatchdog } from './silence-watchdog.js';

export const DISCLOSURE_SETTLE_MS = 1500;

export interface RelaySessionFlowDeps {
  readonly clock: Clock;
  readonly sttHints: readonly string[];
  readonly disclosureText: string;
  readonly watchdog: SilenceWatchdog;
  readonly emit: (frame: RelayOutgoingFrame) => void;
}

/** Owns relay session identity, disclosure timing, and speaker events. */
export class RelaySessionFlow {
  private readonly deps: RelaySessionFlowDeps;
  private relaySessionId: string | undefined;
  private disclosureSent = false;
  private settleDeadlineMs: number | undefined;

  public constructor(deps: RelaySessionFlowDeps) {
    this.deps = deps;
  }

  public getRelaySessionId(): string | undefined {
    return this.relaySessionId;
  }

  public handleSetup(
    sessionId: string,
    connectionType: 'initial' | 'reconnect' | undefined,
  ): void {
    this.relaySessionId = sessionId;
    if (this.deps.sttHints.length > 0) {
      this.deps.emit({ type: 'hints', hints: this.deps.sttHints.join(',') });
    }
    if (connectionType === 'reconnect') {
      this.disclosureSent = true;
      this.settleDeadlineMs = undefined;
      return;
    }
    if (!this.disclosureSent) {
      this.settleDeadlineMs = this.deps.clock.nowMs() + DISCLOSURE_SETTLE_MS;
    }
  }

  public tickDisclosure(nowMs: number): void {
    if (
      !this.disclosureSent
      && this.settleDeadlineMs !== undefined
      && nowMs >= this.settleDeadlineMs
    ) {
      this.emitDisclosureIfNeeded();
    }
  }

  public onAmdHumanDetected(): void {
    this.emitDisclosureIfNeeded();
  }

  public handleSpeakerEvent(
    event:
      | 'agentSpeaking'
      | 'agentSpeechEnd'
      | 'clientSpeaking'
      | 'clientSpeechEnd'
      | undefined,
    speaker: 'agent' | 'client' | undefined,
    status: 'started' | 'ended' | undefined,
  ): void {
    const isAgentEnded =
      event === 'agentSpeechEnd' || (speaker === 'agent' && status === 'ended');
    if (isAgentEnded) {
      this.deps.watchdog.arm();
      return;
    }
    const isClientSpeaking =
      event === 'clientSpeaking' || (speaker === 'client' && status === 'started');
    if (isClientSpeaking) {
      this.deps.watchdog.cancel();
    }
  }

  public emitDisclosureIfNeeded(): void {
    if (this.disclosureSent) {
      return;
    }
    this.disclosureSent = true;
    this.settleDeadlineMs = undefined;
    this.deps.emit({
      type: 'text',
      token: this.deps.disclosureText,
      last: true,
      interruptible: false,
      preemptible: false,
    });
  }
}
