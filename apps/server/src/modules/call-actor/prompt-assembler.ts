import type { FreightMilestone, SharedBlackboard } from '@swarm-voice/contracts';
import type { LlmChatMessage } from '../../infra/llm/llm-gateway.js';
import { deriveCallDirective } from '../coordinator/blackboard-builder.js';
import { buildFreightMilestoneScript } from './freight-milestone-scripts.js';

export const MAX_LOCAL_TURNS = 8;

export interface LocalTurn {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface PromptAssemblyInput {
  readonly goal: string;
  readonly targetName: string;
  readonly targetCallId: string;
  readonly hardConstraints: readonly string[];
  readonly turns: readonly LocalTurn[];
  readonly rollingSummary?: string;
  readonly blackboard: SharedBlackboard;
  readonly callerIdE164?: string;
  readonly collectContactDetails?: boolean;
  readonly milestone?: FreightMilestone;
}

const SPOKEN_DIGITS: Readonly<Record<string, string>> = {
  '+': 'plus',
  '0': 'zero',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
};

const SPOKEN_PUNCTUATION: Readonly<Record<string, string>> = {
  '-': 'dash',
  '_': 'underscore',
  '.': 'dot',
  '/': 'slash',
  ' ': 'space',
};

export function spellPhoneDigits(e164: string): string {
  return [...e164]
    .map((character) => SPOKEN_DIGITS[character] ?? character)
    .join(' ');
}

/**
 * Spells an alphanumeric identifier (BOL or seal number) for a critical
 * readback: digits become words, letters are separated, punctuation is named.
 */
export function spellReadback(value: string): string {
  return [...value.toUpperCase()]
    .map((character) =>
      SPOKEN_DIGITS[character]
      ?? SPOKEN_PUNCTUATION[character]
      ?? character)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function buildRollingSummary(overflow: readonly LocalTurn[]): string {  const sentences: string[] = [];
  for (const turn of overflow) {
    for (const part of turn.content.split(/(?<=[.!?])\s+/u)) {
      const sentence = part.trim();
      if (sentence.length > 0) {
        sentences.push(sentence);
      }
    }
  }
  if (sentences.length <= 3) {
    return sentences.join(' ');
  }
  return [...sentences.slice(0, 2), sentences[sentences.length - 1] ?? ''].join(' ');
}

/** Combines the rehydration summary with the overflow rolling summary. */
export function buildRollingContext(
  resumeSummary: string | undefined,
  turns: readonly LocalTurn[],
): string | undefined {
  const parts: string[] = [];
  if (resumeSummary !== undefined) {
    parts.push(resumeSummary);
  }
  if (turns.length > MAX_LOCAL_TURNS) {
    parts.push(buildRollingSummary(turns.slice(0, turns.length - MAX_LOCAL_TURNS)));
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export interface AssembledPrompt {  readonly zone1System: string;
  readonly zone2Summary: string | undefined;
  readonly zone2Turns: readonly LocalTurn[];
  readonly zone3BlackboardJson: string;
  readonly messages: readonly LlmChatMessage[];
}

const PRIMACY_ANCHOR_RULES = [
  'You are an AI phone agent calling on behalf of a user.',
  'NEVER fabricate facts, prices, times, or confirmation codes.',
  'If you lack a required user fact, call escalate_to_user instead of guessing.',
  'TTS SPOKEN-FRIENDLY RULES:',
  '- Output plain spoken words only; NEVER use raw markdown (*, **, #, backticks,',
  '  bullet lists).',
  '- Spell out symbols and abbreviations in full (say "dollars" not "$",',
  '  "percent" not "%", "Street" not "St.").',
  '- Space out acronyms letter by letter for clear pronunciation (e.g., "V I N",',
  '  "E T A", "I D").',
  '- Do NOT emit SSML tags (no <break>, <prosody>, or <say-as>) for',
  '  ElevenLabs v3/v4 compatibility.',
].join('\n');

export function buildZone1SystemPrompt(
  goal: string,
  targetName: string,
  hardConstraints: readonly string[],
  callerIdE164?: string,
  collectContactDetails?: boolean,
  milestone?: FreightMilestone,
): string {
  const constraintsBlock =
    hardConstraints.length > 0
      ? `HARD CONSTRAINTS:\n${hardConstraints.map((c) => `- ${c}`).join('\n')}`
      : 'HARD CONSTRAINTS: None.';

  const blocks = [
    PRIMACY_ANCHOR_RULES,
    `TARGET: ${targetName}`,
    `GOAL: ${goal}`,
    constraintsBlock,
  ];

  if (callerIdE164 !== undefined) {
    blocks.push(
      [
        `CALLBACK NUMBER: ${callerIdE164}`,
        `Say it as: ${spellPhoneDigits(callerIdE164)}`,
        'If the counterparty asks for a callback number, give this number directly.',
        'Never escalate to the campaign owner just to obtain this number.',
      ].join('\n'),
    );
  }

  if (collectContactDetails === true) {
    blocks.push(
      [
        'CALLBACK CONTACT:',
        'Before ending a gathering call that needs a callback, ask for a contact',
        'name, direct extension, or reference ID.',
        'Record only details the counterparty actually provides; never invent them.',
      ].join('\n'),
    );
  }

  if (milestone !== undefined) {
    blocks.push(buildFreightMilestoneScript(milestone));
  }

  return blocks.join('\n\n');
}

export function buildCompactBlackboardJson(
  blackboard: SharedBlackboard,
  targetCallId: string,
): string {
  const directive = deriveCallDirective(
    blackboard.status,
    blackboard.lock_state,
    blackboard.best_candidate,
    targetCallId,
  );
  const compact: Record<string, unknown> = {
    v: blackboard.blackboard_version,
    st: blackboard.status,
    dir: directive,
    act: blackboard.active_call_count,
  };
  if (blackboard.lock_state.status === 'LOCKED') {
    const lock: Record<string, unknown> = {
      by: blackboard.lock_state.holder_call_id,
    };
    const isHolder = blackboard.lock_state.holder_call_id === targetCallId;
    if (isHolder && blackboard.lock_state.lease_token !== undefined) {
      lock['tok'] = blackboard.lock_state.lease_token;
    }
    compact['lock'] = lock;
  }
  if (blackboard.best_candidate !== null) {
    compact['best'] = {
      id: blackboard.best_candidate.target_call_id,
      sc: blackboard.best_candidate.score,
    };
  }
  if (Object.keys(blackboard.verified_user_facts).length > 0) {
    compact['facts'] = blackboard.verified_user_facts;
  }
  return JSON.stringify(compact);
}

export function assemblePrompt(input: PromptAssemblyInput): AssembledPrompt {
  const zone1System = buildZone1SystemPrompt(
    input.goal,
    input.targetName,
    input.hardConstraints,
    input.callerIdE164,
    input.collectContactDetails,
    input.milestone,
  );

  const zone2Turns =
    input.turns.length > MAX_LOCAL_TURNS
      ? input.turns.slice(input.turns.length - MAX_LOCAL_TURNS)
      : [...input.turns];

  const zone2Summary =
    input.rollingSummary !== undefined && input.rollingSummary.trim().length > 0
      ? input.rollingSummary.trim()
      : undefined;

  const zone3BlackboardJson = buildCompactBlackboardJson(
    input.blackboard,
    input.targetCallId,
  );

  const messages: LlmChatMessage[] = [{ role: 'system', content: zone1System }];
  if (zone2Summary !== undefined) {
    messages.push({
      role: 'system',
      content: `CONVERSATION SUMMARY: ${zone2Summary}`,
    });
  }
  for (const turn of zone2Turns) {
    messages.push({ role: turn.role, content: turn.content });
  }
  messages.push({
    role: 'system',
    content: `SHARED_BLACKBOARD: ${zone3BlackboardJson}`,
  });

  return {
    zone1System,
    zone2Summary,
    zone2Turns,
    zone3BlackboardJson,
    messages,
  };
}
