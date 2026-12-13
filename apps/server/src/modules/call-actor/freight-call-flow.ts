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
  Record<'DIALING' | 'BUSY_SMS_FALLBACK' | 'PAGED_NO_DISPATCHER', string>
> = {
  DIALING: 'I am transferring you to a dispatcher now. Please hold.',
  BUSY_SMS_FALLBACK:
    'Our dispatcher is on another line. I sent them a message and they will ' +
    'call you back shortly. Goodbye.',
  PAGED_NO_DISPATCHER:
    'No dispatcher is on the desk right now. I paged the desk and someone will ' +
    'call you back as soon as they are free. Goodbye.',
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
 * reporting, broker dialing, and the transfer-line playback handshake.
 */
export class FreightCallFlow {
  private readonly deps: FreightCallFlowDeps;
  private latched = false;
  private dispatched = false;
  private ttsPending = false;
  private deadlineMs: number | undefined;
  private outcome: 'DIALING' | 'BUSY_SMS_FALLBACK' | 'PAGED_NO_DISPATCHER' | undefined;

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

    let outcome: 'DIALING' | 'BUSY_SMS_FALLBACK' | 'PAGED_NO_DISPATCHER' =
      'BUSY_SMS_FALLBACK';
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
        'Failed to escalate freight exception to the broker',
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
    if (this.outcome !== 'DIALING') {
      // The driver was never held, so ending the AI leg is safe.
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
        'Failed to place the driver leg on hold for transfer',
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
