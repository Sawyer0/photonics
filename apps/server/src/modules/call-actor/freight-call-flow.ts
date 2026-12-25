import type { SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { Logger } from '../../infra/logger.js';
import { detectFreightException } from './freight-exception-detector.js';
import type { LocalTurn } from './prompt-assembler.js';
import type { CoordinatorPort } from './tool-executor.js';
import type { VoiceSession } from './voice-session.js';

/** Fallback wait for `tokens-played` after a RED closing line. */
export const EXCEPTION_TTS_SAFETY_MS = 3000;

const FREIGHT_ESCALATION_CLOSING: Readonly<
  Record<
    'DISPATCHER_AVAILABLE' | 'DISPATCHER_BUSY' | 'NO_DISPATCHER_ON_SHIFT' | 'ESCALATION_FAILED',
    string
  >
> = {
  DISPATCHER_AVAILABLE: 'A dispatcher is joining now. Please hold.',
  DISPATCHER_BUSY:
    'The dispatcher is on another line and will join when free. Please hold.',
  NO_DISPATCHER_ON_SHIFT:
    'No dispatcher is on the desk right now. One will join once available. Please hold.',
  ESCALATION_FAILED:
    'I could not reach the desk right now. We will follow up shortly. Goodbye.',
};

export interface FreightCallFlowDeps {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly coordinator: CoordinatorPort;
  readonly session: VoiceSession;
  readonly getBlackboard: () => SharedBlackboard;
  readonly setBlackboard: (next: SharedBlackboard) => void;
}

/**
 * Owns the deterministic freight exception escalation: latching, RED fact
 * reporting, desk escalation, and the hold-line playback handshake.
 */
export class FreightCallFlow {
  private readonly deps: FreightCallFlowDeps;
  private latched = false;
  private dispatched = false;
  private ttsPending = false;
  private deadlineMs: number | undefined;
  private outcome:
    | 'DISPATCHER_AVAILABLE'
    | 'DISPATCHER_BUSY'
    | 'NO_DISPATCHER_ON_SHIFT'
    | 'ESCALATION_FAILED'
    | undefined;

  public constructor(deps: FreightCallFlowDeps) {
    this.deps = deps;
  }

  public isLatched(): boolean {
    return this.latched;
  }

  /** Returns true when the prompt was consumed and the LLM must be skipped. */
  public async maybeHandle(turns: readonly LocalTurn[]): Promise<boolean> {
    if (this.latched) {
      return true;
    }
    const detected = detectFreightException(turns);
    if (detected === null) {
      return false;
    }
    await this.escalate(detected.category, detected.evidence);
    return true;
  }

  public handleTokensPlayed(): void {
    if (this.ttsPending) {
      void this.finish();
    }
  }

  public tick(nowMs: number): void {
    if (
      this.ttsPending
      && !this.dispatched
      && this.deadlineMs !== undefined
      && nowMs >= this.deadlineMs
    ) {
      void this.finish();
    }
  }

  private async escalate(category: string, evidence: string): Promise<void> {
    this.latched = true;
    const deps = this.deps;
    const facts: ReadonlyArray<readonly [string, string]> = [
      ['load_status', 'RED'],
      ['escalation_reason', category],
    ];
    for (const [factKey, factValue] of facts) {
      try {
        const reported = await deps.coordinator.reportFact({
          campaignId: deps.campaignId,
          targetCallId: deps.targetCallId,
          factKey,
          factValue,
          confidence: 1,
        });
        deps.setBlackboard(reported.blackboard);
      } catch (err: unknown) {
        deps.logger.warn(
          { ...this.correlation(), err, event: 'freight_fact_report_failed', factKey },
          'Failed to report freight exception fact',
        );
      }
    }

    let outcome:
      | 'DISPATCHER_AVAILABLE'
      | 'DISPATCHER_BUSY'
      | 'NO_DISPATCHER_ON_SHIFT'
      | 'ESCALATION_FAILED' = 'ESCALATION_FAILED';
    try {
      outcome = await deps.coordinator.escalateToUser({
        campaignId: deps.campaignId,
        targetCallId: deps.targetCallId,
        missingFactKeys: [category],
        reason: `Driver reported ${category}: ${evidence}`,
      });
    } catch (err: unknown) {
      deps.logger.warn(
        { ...this.correlation(), err, event: 'freight_escalation_failed' },
        'Failed to escalate freight exception to the desk',
      );
    }

    this.outcome = outcome;
    this.ttsPending = true;
    this.deadlineMs = deps.clock.nowMs() + EXCEPTION_TTS_SAFETY_MS;
    await deps.session.speak({
      token: FREIGHT_ESCALATION_CLOSING[outcome],
      last: true,
      interruptible: false,
      preemptible: false,
    });
  }

  private async finish(): Promise<void> {
    if (this.dispatched) {
      return;
    }
    this.dispatched = true;
    this.ttsPending = false;
    this.deadlineMs = undefined;
    if (this.outcome === 'ESCALATION_FAILED') {
      await this.deps.session.end();
      return;
    }
    try {
      await this.deps.coordinator.holdForTransfer?.({
        campaignId: this.deps.campaignId,
        targetCallId: this.deps.targetCallId,
      });
    } catch (err: unknown) {
      this.deps.logger.warn(
        { ...this.correlation(), err, event: 'transfer_hold_failed' },
        'Failed to place the driver leg on hold',
      );
    }
  }

  private correlation(): Record<string, string> {
    return {
      campaign_id: this.deps.campaignId,
      target_call_id: this.deps.targetCallId,
    };
  }
}
