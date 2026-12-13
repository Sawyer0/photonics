/** How often a waiting driver may hear the hold message. */
export const HOLD_REPEAT_CADENCE_SECONDS = 30;

/** Bounded repeats: after this the desk stays quiet instead of looping. */
export const MAX_HOLD_REPEATS = 3;

export interface HoldMessage {
  readonly position: number;
  readonly estimatedWaitSeconds: number;
  readonly text: string;
}

const ORDINAL_WORDS: readonly string[] = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
];

function ordinal(position: number): string {
  return ORDINAL_WORDS[position - 1] ?? `number ${position}`;
}

function pluralMinutes(minutes: number): string {
  return minutes === 1 ? "minute" : "minutes";
}

/**
 * Builds the waiting-driver message: paged, position, and a coarse estimate.
 * The estimate is always phrased as an estimate, never a promise.
 */
export function buildHoldMessage(input: {
  readonly position: number;
  readonly averageHandleSeconds: number;
}): HoldMessage {
  const position = Math.max(1, Math.floor(input.position));
  const average = Math.max(0, input.averageHandleSeconds);
  const estimatedWaitSeconds = Math.round((position * average) / 60) * 60;
  const minutes = Math.max(1, Math.round(estimatedWaitSeconds / 60));
  return {
    position,
    estimatedWaitSeconds,
    text:
      "A dispatcher has been paged. " +
      `You are ${ordinal(position)} in line. ` +
      `The estimated wait is about ${minutes} ${pluralMinutes(minutes)}.`,
  };
}

/** Repeats are bounded by cadence and count, so the hold never loops. */
export function planHoldCadence(): {
  readonly cadenceSeconds: number;
  readonly repeatCount: number;
} {
  return {
    cadenceSeconds: HOLD_REPEAT_CADENCE_SECONDS,
    repeatCount: MAX_HOLD_REPEATS,
  };
}
