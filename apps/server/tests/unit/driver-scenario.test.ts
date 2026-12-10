import { describe, expect, it } from 'vitest';
import {
  openingLine,
  parseSimDriverScenario,
  replyToPrompt,
} from '../../src/modules/demo-simulator/driver-scenario.js';

describe('driver simulator scenarios', () => {
  it('accepts only known scenarios', () => {
    expect(parseSimDriverScenario('in-transit')).toBe('in-transit');
    expect(parseSimDriverScenario('at-pickup')).toBe('at-pickup');
    expect(parseSimDriverScenario('breakdown')).toBe('breakdown');
    expect(parseSimDriverScenario('unknown')).toBeUndefined();
  });

  it('opens each scenario with a driver line', () => {
    expect(openingLine('in-transit')).toContain('Denver');
    expect(openingLine('at-pickup')).toContain('shipper dock');
    expect(openingLine('breakdown')).toContain('problem');
  });

  it('answers BOL and city prompts from the script', () => {
    expect(replyToPrompt('in-transit', 'What is the BOL number?', 1))
      .toContain('nine nine one two zero');
    expect(replyToPrompt('in-transit', 'What city are you in?', 1))
      .toContain('Denver');
  });

  it('latches the breakdown scenario after the first turn', () => {
    expect(replyToPrompt('breakdown', 'How can I help?', 1)).toContain('blew a tire');
  });
});
