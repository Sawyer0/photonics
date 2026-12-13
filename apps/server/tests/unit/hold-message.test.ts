import { describe, expect, it } from "vitest";
import {
  HOLD_REPEAT_CADENCE_SECONDS,
  MAX_HOLD_REPEATS,
  buildHoldMessage,
  planHoldCadence,
} from "../../src/modules/dispatcher-desk/hold-message.js";

describe("hold message", () => {
  it("names the position and estimates from recent handle time", () => {
    const message = buildHoldMessage({
      position: 3,
      averageHandleSeconds: 180,
    });
    expect(message.position).toBe(3);
    expect(message.estimatedWaitSeconds).toBe(540);
    expect(message.text).toContain("third in line");
    expect(message.text).toContain("about 9 minutes");
    expect(message.text).toContain("paged");
  });

  it("uses the four minute default when there is no history", () => {
    const message = buildHoldMessage({
      position: 1,
      averageHandleSeconds: 240,
    });
    expect(message.text).toContain("first in line");
    expect(message.text).toContain("about 4 minutes");
  });

  it("is always phrased as an estimate, never a promise", () => {
    const message = buildHoldMessage({
      position: 2,
      averageHandleSeconds: 100,
    });
    expect(message.text).toContain("estimated");
    expect(message.text).toContain("about");
  });

  it("bounds repeats by cadence and count", () => {
    const cadence = planHoldCadence();
    expect(cadence.cadenceSeconds).toBe(HOLD_REPEAT_CADENCE_SECONDS);
    expect(cadence.repeatCount).toBe(MAX_HOLD_REPEATS);
  });

  it("clamps a nonsensical position to the first slot", () => {
    const message = buildHoldMessage({
      position: 0,
      averageHandleSeconds: 240,
    });
    expect(message.position).toBe(1);
  });
});
