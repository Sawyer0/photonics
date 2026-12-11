import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/infra/clock.js';
import {
  TurnDetector,
  type TurnDetectorEvent,
} from '../../src/modules/call-actor/turn-detector.js';

const FRAME_BYTES = 160;
const FRAME_MS = 20;

const SILENCE_FRAME = Buffer.alloc(FRAME_BYTES, 0xff);
const VOICED_FRAME = Buffer.alloc(FRAME_BYTES, 0x00);

function makeDetector(clock: FakeClock): TurnDetector {
  return new TurnDetector({
    clock,
    minSpeechMs: 60,
    endSilenceMs: 40,
    energyThreshold: 500,
  });
}

/** Pushes one frame, advancing the clock by a full frame beforehand. */
function pushAfterAdvance(
  detector: TurnDetector,
  clock: FakeClock,
  frame: Buffer,
): readonly TurnDetectorEvent[] {
  clock.advanceByMs(FRAME_MS);
  return detector.pushFrame(frame);
}

describe('TurnDetector', () => {
  it('emits no events for silence frames', () => {
    const clock = new FakeClock(0);
    const detector = makeDetector(clock);

    const events = [
      ...pushAfterAdvance(detector, clock, SILENCE_FRAME),
      ...pushAfterAdvance(detector, clock, SILENCE_FRAME),
      ...pushAfterAdvance(detector, clock, SILENCE_FRAME),
    ];

    expect(events).toEqual([]);
    expect(detector.isSpeaking()).toBe(false);
  });

  it('emits exactly one speech_started for a run of voiced frames', () => {
    const clock = new FakeClock(0);
    const detector = makeDetector(clock);

    const first = pushAfterAdvance(detector, clock, VOICED_FRAME);
    const second = pushAfterAdvance(detector, clock, VOICED_FRAME);
    const third = pushAfterAdvance(detector, clock, VOICED_FRAME);

    expect(first).toEqual([{ type: 'speech_started' }]);
    expect(second).toEqual([]);
    expect(third).toEqual([]);
    expect(detector.isSpeaking()).toBe(true);
  });

  it('emits utterance_final after end silence when speech is long enough', () => {
    const clock = new FakeClock(0);
    const detector = makeDetector(clock);

    pushAfterAdvance(detector, clock, VOICED_FRAME);
    pushAfterAdvance(detector, clock, VOICED_FRAME);
    pushAfterAdvance(detector, clock, VOICED_FRAME);
    pushAfterAdvance(detector, clock, VOICED_FRAME);

    const early = pushAfterAdvance(detector, clock, SILENCE_FRAME);
    expect(early).toEqual([]);

    const final = pushAfterAdvance(detector, clock, SILENCE_FRAME);
    expect(final).toEqual([{ type: 'utterance_final' }]);
    expect(detector.isSpeaking()).toBe(false);
  });

  it('emits speech_started but no utterance_final for a short blip', () => {
    const clock = new FakeClock(0);
    const detector = makeDetector(clock);

    const started = pushAfterAdvance(detector, clock, VOICED_FRAME);
    expect(started).toEqual([{ type: 'speech_started' }]);

    const firstSilence = pushAfterAdvance(detector, clock, SILENCE_FRAME);
    expect(firstSilence).toEqual([]);

    const settled = pushAfterAdvance(detector, clock, SILENCE_FRAME);
    expect(settled).toEqual([]);
    expect(detector.isSpeaking()).toBe(false);
  });

  it('starts a new speech_started when voice returns after silence', () => {
    const clock = new FakeClock(0);
    const detector = makeDetector(clock);

    pushAfterAdvance(detector, clock, VOICED_FRAME);
    pushAfterAdvance(detector, clock, SILENCE_FRAME);
    pushAfterAdvance(detector, clock, SILENCE_FRAME);
    expect(detector.isSpeaking()).toBe(false);

    const restarted = pushAfterAdvance(detector, clock, VOICED_FRAME);
    expect(restarted).toEqual([{ type: 'speech_started' }]);
    expect(detector.isSpeaking()).toBe(true);
  });
});
