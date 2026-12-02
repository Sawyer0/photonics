export interface Clock {
  now(): Date;
  nowMs(): number;
}

export function toUtcIso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

export function isoAfterSeconds(clock: Clock, seconds: number): string {
  return toUtcIso(clock.nowMs() + seconds * 1000);
}

export class SystemClock implements Clock {
  public now(): Date {
    return new Date();
  }

  public nowMs(): number {
    return Date.now();
  }
}

export class FakeClock implements Clock {
  private currentMs: number;

  public constructor(initialIsoOrMs: string | number = "2026-12-02T12:00:00.000Z") {
    this.currentMs =
      typeof initialIsoOrMs === "number" ? initialIsoOrMs : Date.parse(initialIsoOrMs);
  }

  public now(): Date {
    return new Date(this.currentMs);
  }

  public nowMs(): number {
    return this.currentMs;
  }

  public advanceByMs(deltaMs: number): void {
    this.currentMs += deltaMs;
  }

  public setNow(isoOrMs: string | number): void {
    this.currentMs = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  }
}
