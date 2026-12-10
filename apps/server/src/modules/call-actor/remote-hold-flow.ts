import type { Logger } from '../../infra/logger.js';
import type { LocalTurn } from './prompt-assembler.js';
import type { RelayOutgoingFrame } from './relay-protocol.js';
import type { SilenceWatchdog } from './silence-watchdog.js';
import type { CoordinatorPort } from './tool-executor.js';

export interface RemoteHoldFlowDeps {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly coordinator: CoordinatorPort;
  readonly logger: Logger;
  readonly watchdog: SilenceWatchdog;
  readonly turns: LocalTurn[];
  readonly emit: (frame: RelayOutgoingFrame) => void;
}

/** Tracks the counterparty placing the agent on hold and resuming it. */
export class RemoteHoldFlow {
  private readonly deps: RemoteHoldFlowDeps;
  private readonly holdUtterances: string[] = [];
  private onRemoteHold = false;

  public constructor(deps: RemoteHoldFlowDeps) {
    this.deps = deps;
  }

  public isOnRemoteHold(): boolean {
    return this.onRemoteHold;
  }

  public getHoldUtterances(): readonly string[] {
    return this.holdUtterances;
  }

  public begin(): void {
    if (this.onRemoteHold) {
      return;
    }
    this.onRemoteHold = true;
    this.deps.watchdog.cancel();
    this.emitConfig(true);
  }

  public async handlePrompt(
    voicePrompt: string,
    holdPhrase: boolean,
  ): Promise<boolean> {
    if (!this.onRemoteHold && !holdPhrase) {
      return false;
    }
    this.deps.watchdog.cancel();
    this.deps.turns.push({ role: 'user', content: voicePrompt });
    this.holdUtterances.push(voicePrompt);
    if (holdPhrase) {
      if (!this.onRemoteHold) {
        this.begin();
        try {
          await this.deps.coordinator.enterRemoteHold({
            campaignId: this.deps.campaignId,
            targetCallId: this.deps.targetCallId,
            reason: voicePrompt.slice(0, 200),
          });
        } catch (err: unknown) {
          this.deps.logger.warn(
            { ...this.correlation(), err, event: 'remote_hold_entry_failed' },
            'Failed to persist remote hold entry',
          );
        }
      }
      return true;
    }
    this.onRemoteHold = false;
    this.emitConfig(false);
    try {
      await this.deps.coordinator.resumeRemoteHold({
        campaignId: this.deps.campaignId,
        targetCallId: this.deps.targetCallId,
      });
    } catch (err: unknown) {
      this.deps.logger.warn(
        { ...this.correlation(), err, event: 'remote_hold_resume_failed' },
        'Failed to persist remote hold resume',
      );
    }
    this.deps.emit({
      type: 'text',
      token: 'Thanks for holding. I am still here; let us continue.',
      last: true,
      interruptible: true,
      preemptible: true,
    });
    return true;
  }

  private emitConfig(hold: boolean): void {
    this.deps.emit({
      type: 'config',
      session: {
        speechTimeout: hold ? '5000' : '2000',
        turnMinSilence: hold ? '1500' : '300',
      },
    });
  }

  private correlation(): Record<string, string> {
    return {
      campaign_id: this.deps.campaignId,
      target_call_id: this.deps.targetCallId,
    };
  }
}
