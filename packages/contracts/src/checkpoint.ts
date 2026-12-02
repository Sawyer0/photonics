import { z } from 'zod';

export const CounterpartyTypeSchema = z.enum([
  'HUMAN',
  'IVR',
  'VOICEMAIL',
  'UNKNOWN',
]);
export type CounterpartyType = z.infer<typeof CounterpartyTypeSchema>;

export const CallStatusSchema = z.enum([
  'QUEUED',
  'DIALING',
  'RINGING',
  'IN_PROGRESS',
  'ON_HOLD',
  'ON_REMOTE_HOLD',
  'OFFER_EXTRACTED',
  'AWAITING_USER_INFO',
  'CALLBACK_SCHEDULED',
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
]);
export type CallStatus = z.infer<typeof CallStatusSchema>;

export const ResumeAnchorSchema = z.object({
  turn_index: z.number().int().nonnegative(),
  last_utterance_id: z.string().min(1).optional(),
  summary: z.string().min(1),
  contact_name: z.string().min(1).optional(),
  extension: z.string().min(1).optional(),
  reference_id: z.string().min(1).optional(),
  captured_at: z.string().datetime({ offset: true }),
});
export type ResumeAnchor = z.infer<typeof ResumeAnchorSchema>;

export const CallCheckpointSchema = z.object({
  target_call_id: z.string().min(1),
  campaign_id: z.string().min(1),
  target_id: z.string().min(1),
  target_name: z.string().min(1),
  target_phone: z.string().min(1),
  status: CallStatusSchema,
  counterparty_type: CounterpartyTypeSchema,
  attempt_count: z.number().int().nonnegative(),
  last_blackboard_version: z.number().int().nonnegative(),
  facts: z.record(z.string(), z.unknown()),
  caveats: z.array(z.string().min(1)).default([]),
  missing_fact_keys: z.array(z.string().min(1)).optional(),
  resume_anchor: ResumeAnchorSchema.nullable(),
  callback_at: z.string().datetime({ offset: true }).nullable(),
  updated_at: z.string().datetime({ offset: true }),
});
export type CallCheckpoint = z.infer<typeof CallCheckpointSchema>;
