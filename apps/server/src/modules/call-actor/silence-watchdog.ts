import type { Clock } from '../../infra/clock.js';

export type SilenceWatchdogAction = 'NONE' | 'PROMPT_CHECK_IN' | 'CLOSE_GRACEFULLY';

export interface SilenceWatchdogOptions {
  readonly clock: Clock;
  readonly silenceTimeoutMs: number;
}

export class SilenceWatchdog {
  private readonly clock: Clock;
  private readonly silenceTimeoutMs: number;
  private armedAtMs: number | undefined;
  private promptCount = 0;

  public constructor(options: SilenceWatchdogOptions) {
    this.clock = options.clock;
    this.silenceTimeoutMs = options.silenceTimeoutMs;
  }

  public arm(): void {
    this.armedAtMs = this.clock.nowMs();
  }

  public cancel(): void {
    this.armedAtMs = undefined;
    this.promptCount = 0;
  }

  public isArmed(): boolean {
    return this.armedAtMs !== undefined;
  }

  public getPromptCount(): number {
    return this.promptCount;
  }

  public tick(): SilenceWatchdogAction {
    if (this.armedAtMs === undefined) {
      return 'NONE';
    }
    const elapsedMs = this.clock.nowMs() - this.armedAtMs;
    if (elapsedMs < this.silenceTimeoutMs) {
      return 'NONE';
    }
    this.armedAtMs = undefined;
    if (this.promptCount === 0) {
      this.promptCount = 1;
      return 'PROMPT_CHECK_IN';
    }
    return 'CLOSE_GRACEFULLY';
  }
}
