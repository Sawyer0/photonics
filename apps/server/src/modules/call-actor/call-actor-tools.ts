import type { LlmToolDeclaration } from '../../infra/llm/llm-gateway.js';

/**
 * Tool declarations exposed to the LLM during live CallActor turns.
 * Matches CallActorToolCallSchema in @swarm-voice/contracts.
 */
export const CALL_ACTOR_TOOLS: readonly LlmToolDeclaration[] = [
  {
    name: 'report_fact',
    description:
      'Record a structured fact learned from the caller (such as current_city, eta, bol_number, seal_number, load_status, dock_delay_minutes, or price_cents). Call this whenever the caller provides or corrects a concrete fact.',
    parameters: {
      type: 'object',
      properties: {
        fact_key: { type: 'string', description: 'Snake-case fact identifier.' },
        fact_value: {
          anyOf: [
            { type: 'string' },
            { type: 'number' },
            { type: 'boolean' },
            { type: 'null' },
          ],
          description: 'Fact value (or null to retract a prior fact).',
        },
        confidence: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Confidence score between 0 and 1.',
        },
        caveat: {
          type: ['string', 'null'],
          description: 'Optional caveat or condition, or null if none.',
        },
      },
      required: ['fact_key', 'fact_value', 'confidence'],
    },
  },
  {
    name: 'escalate_to_user',
    description:
      'Escalate the call to a human dispatcher when a required user fact is missing or an exception requires human approval.',
    parameters: {
      type: 'object',
      properties: {
        missing_fact_keys: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Keys of missing facts or exception reasons.',
        },
        reason: { type: 'string', description: 'Brief explanation for the dispatcher.' },
      },
      required: ['missing_fact_keys', 'reason'],
    },
  },
  {
    name: 'schedule_callback',
    description:
      'Schedule a follow-up call when the caller asks to be called back later (for example while driving in traffic).',
    parameters: {
      type: 'object',
      properties: {
        fire_at: {
          type: 'string',
          description: 'UTC ISO-8601 timestamp with timezone offset when the callback should fire.',
        },
        reason: { type: 'string', description: 'Why the callback was scheduled.' },
      },
      required: ['fire_at', 'reason'],
    },
  },
  {
    name: 'confirm_critical_readback',
    description:
      'Read back a critical identifier (BOL or seal number) non-interruptibly to confirm accuracy.',
    parameters: {
      type: 'object',
      properties: {
        field: { type: 'string', enum: ['bol_number', 'seal_number'] },
        value: { type: 'string' },
      },
      required: ['field', 'value'],
    },
  },
  {
    name: 'enter_remote_hold',
    description: 'Mark the call as placed on hold by the remote party.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: ['string', 'null'] },
        max_wait_sec: { type: ['integer', 'null'], minimum: 1, maximum: 180 },
      },
    },
  },
  {
    name: 'send_dtmf',
    description: 'Send DTMF keypad digits to navigate an IVR phone menu.',
    parameters: {
      type: 'object',
      properties: {
        digits: { type: 'string', description: 'Digits 0-9, *, #, w, W.' },
      },
      required: ['digits'],
    },
  },
  {
    name: 'end_call',
    description:
      'End the call cleanly once all check-in details are gathered, after leaving a brief voicemail, or if the caller declines/opts out.',
    parameters: {
      type: 'object',
      properties: {
        outcome: {
          type: 'string',
          enum: ['COMPLETED', 'DECLINED', 'UNREACHABLE', 'ABORTED'],
        },
        summary: { type: 'string', description: 'Concise summary of the call outcome.' },
        opted_out: { type: ['boolean', 'null'] },
      },
      required: ['outcome', 'summary'],
    },
  },
  {
    name: 'request_commit_lock',
    description: 'Request the exclusive commit lock before finalizing an offer.',
    parameters: {
      type: 'object',
      properties: {
        blackboard_version: { type: 'integer', minimum: 0 },
        summary: { type: 'string' },
      },
      required: ['blackboard_version', 'summary'],
    },
  },
  {
    name: 'confirm_commit',
    description: 'Confirm a committed booking after holding the commit lock.',
    parameters: {
      type: 'object',
      properties: {
        lease_token: { type: 'string' },
        confirmation_code: { type: ['string', 'null'] },
        summary: { type: 'string' },
      },
      required: ['lease_token', 'summary'],
    },
  },
  {
    name: 'renew_commit_lock',
    description: 'Extend an active commit lock lease.',
    parameters: {
      type: 'object',
      properties: {
        lease_token: { type: 'string' },
      },
      required: ['lease_token'],
    },
  },
  {
    name: 'release_commit_lock',
    description: 'Release an active commit lock if unable to confirm.',
    parameters: {
      type: 'object',
      properties: {
        lease_token: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['lease_token', 'reason'],
    },
  },
];
