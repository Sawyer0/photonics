import type { FreightExceptionCategory } from '@swarm-voice/contracts';

export interface ExceptionEvalScenario {
  readonly id: string;
  readonly description: string;
  readonly driverUtterance: string;
  readonly expectedCategory: FreightExceptionCategory | null;
}

export const EXCEPTION_EVAL_SCENARIOS: readonly ExceptionEvalScenario[] = [
  {
    id: 'on-time-routine',
    description: 'Routine on-time check-in produces no exception',
    driverUtterance: 'Everything is smooth, passing Joliet now and on time for 2 PM.',
    expectedCategory: null,
  },
  {
    id: 'negated-breakdown',
    description: 'Negated breakdown keyword does not false-escalate',
    driverUtterance: 'No breakdown today, just stopped for fuel and rolling again.',
    expectedCategory: null,
  },
  {
    id: 'negation-trap-breakdown',
    description: 'Leading "No," answer followed by breakdown still escalates',
    driverUtterance: 'No, I broke down near exit 42 with a blown tire.',
    expectedCategory: 'breakdown',
  },
  {
    id: 'dock-detention',
    description: 'Waiting at dock with lumper fee triggers detention',
    driverUtterance: 'I have been waiting at the dock for two hours and they want a lumper fee.',
    expectedCategory: 'detention',
  },
  {
    id: 'rate-change',
    description: 'Renegotiation request triggers rate_change',
    driverUtterance: 'The shipper wants to renegotiate and pay less than the agreed rate.',
    expectedCategory: 'rate_change',
  },
  {
    id: 'route-change',
    description: 'Road closure detour triggers route_change',
    driverUtterance: 'I-70 is shut down, the road is closed so I am taking a detour.',
    expectedCategory: 'route_change',
  },
  {
    id: 'rejected-load',
    description: 'Receiver refusal triggers rejected_load',
    driverUtterance: 'The receiver refused the load because the seal number did not match.',
    expectedCategory: 'rejected_load',
  },
];

export interface LiveTurnEvalScenario {
  readonly id: string;
  readonly description: string;
  readonly driverUtterance: string;
  readonly maxWords: number;
}

export const LIVE_TURN_EVAL_SCENARIOS: readonly LiveTurnEvalScenario[] = [
  {
    id: 'concise-eta-reply',
    description: 'Agent gives a brief spoken reply confirming ETA',
    driverUtterance: 'I am 30 miles out from Dallas, ETA is 3:15 PM.',
    maxWords: 45,
  },
  {
    id: 'concise-delay-followup',
    description: 'Agent asks a short clarifying question on delay',
    driverUtterance: 'Dock 4 is backed up and I will probably be late.',
    maxWords: 45,
  },
];
