/**
 * Scripted driver behavior for the local demo simulator. The simulator plays
 * the driver, so it answers the AI dispatcher's prompts deterministically.
 */
export const SIM_DRIVER_SCENARIOS = ['in-transit', 'at-pickup', 'breakdown'] as const;
export type SimDriverScenario = (typeof SIM_DRIVER_SCENARIOS)[number];

export function parseSimDriverScenario(raw: unknown): SimDriverScenario | undefined {
  return SIM_DRIVER_SCENARIOS.find((scenario) => scenario === raw);
}

export function openingLine(scenario: SimDriverScenario): string {
  switch (scenario) {
    case 'in-transit':
      return 'Hey, this is Mike. I am on the road heading to Denver.';
    case 'at-pickup':
      return 'Hi, Mike here. I am at the shipper dock waiting to get loaded.';
    case 'breakdown':
      return 'This is Mike. I have a problem with the truck right now.';
  }
}

export function replyToPrompt(
  scenario: SimDriverScenario,
  prompt: string,
  turnIndex: number,
): string {
  const lower = prompt.toLowerCase();
  if (scenario === 'breakdown' && turnIndex >= 1) {
    return 'I blew a tire on the shoulder, so I am broken down and need help.';
  }
  if (lower.includes('city') || lower.includes('where')) {
    return 'I am just outside Denver on I-70.';
  }
  if (lower.includes('eta') || lower.includes('when')) {
    return 'I should be there by six this evening.';
  }
  if (lower.includes('bol') || lower.includes('bill of lading')) {
    return 'The BOL number is nine nine one two zero.';
  }
  if (lower.includes('seal')) {
    return 'The seal is intact, number four four two one.';
  }
  if (scenario === 'at-pickup') {
    return 'Trailer is loaded and I am ready to roll.';
  }
  return 'Everything is on schedule, no issues so far.';
}
