import type { FreightExceptionCategory } from '@swarm-voice/contracts';

export interface FreightExceptionMatch {
  readonly category: FreightExceptionCategory;
  readonly evidence: string;
}

interface ExceptionRule {
  readonly category: FreightExceptionCategory;
  readonly pattern: RegExp;
}

/**
 * Deterministic keyword rules for commercial/safety exceptions. These run
 * before LLM tool selection so a RED escalation never depends on model
 * compliance or latency.
 */
const EXCEPTION_RULES: readonly ExceptionRule[] = [
  {
    category: 'breakdown',
    pattern:
      /\b(?:breakdown|broke down|blown (?:out )?tire|blew (?:a |the )?tire|flat tire|engine (?:failure|trouble)|won'?t start|out of service|truck (?:is )?down)\b/iu,
  },
  {
    category: 'rate_change',
    pattern:
      /\b(?:rate (?:change|changed|went up|went down)|different rate|renegotiat\w*|linehaul (?:changed|wrong)|pay(?:ing)? (?:more|less))\b/iu,
  },
  {
    category: 'detention',
    pattern:
      /\b(?:detention|detained|waiting (?:at|for) (?:the )?dock|sitting at the dock|dwell(?:ed)? (?:time|fee)|lumper)\b/iu,
  },
  {
    category: 'route_change',
    pattern:
      /\b(?:route (?:change|changed)|reroute|re-route|different route|road (?:is )?closed|detour)\b/iu,
  },
  {
    category: 'rejected_load',
    pattern:
      /\b(?:reject(?:ed|ing)? (?:the )?load|refus(?:ed|ing) (?:the )?load|won'?t take (?:the )?load)\b/iu,
  },
];

const MAX_SCAN_TURNS = 12;

/**
 * Matches a short negation immediately before a keyword ("no breakdown",
 * "I don't have a flat tire") while ignoring a bare "no," answer ("no, I
 * broke down").
 */
const NEGATION_SUFFIX =
  /(?:^|\W)(?:no|not|never|without|isn'?t|aren'?t|don'?t|doesn'?t|didn'?t|nothing)\s+(?:[a-z]+\s+){0,3}$/iu;

function isNegated(prefix: string): boolean {
  return NEGATION_SUFFIX.test(prefix.slice(-40));
}

export interface FreightExceptionTurn {
  readonly role: string;
  readonly content: string;
}

/**
 * Scans recent driver turns for the first non-negated exception.
 * Pure: no clock, no I/O.
 */
export function detectFreightException(
  turns: readonly FreightExceptionTurn[],
): FreightExceptionMatch | null {
  const driverTurns = turns
    .filter((turn) => turn.role === 'user')
    .slice(-MAX_SCAN_TURNS);
  for (const turn of driverTurns) {
    for (const sentence of turn.content.split(/(?<=[.!?])\s+/u)) {
      for (const rule of EXCEPTION_RULES) {
        const match = rule.pattern.exec(sentence);
        if (match === null) {
          continue;
        }
        if (isNegated(sentence.slice(0, match.index))) {
          continue;
        }
        return {
          category: rule.category,
          evidence: sentence.trim().slice(0, 200),
        };
      }
    }
  }
  return null;
}
