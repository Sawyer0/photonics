import { z } from 'zod';
import { BestCandidateSchema, CampaignStatusSchema, DirectiveTypeSchema } from './blackboard.js';
import { CampaignSpecSchema } from './campaign-spec.js';
import { CallStatusSchema, ResumeAnchorSchema } from './checkpoint.js';

const UtcTimestamp = z.string().datetime({ offset: true });

export const CampaignCreatedEventSchema = z.object({
  type: z.literal('CAMPAIGN_CREATED'),
  campaign_id: z.string().min(1),
  spec: CampaignSpecSchema,
  expires_at: UtcTimestamp,
  occurred_at: UtcTimestamp,
});

export const BlackboardUpdatedEventSchema = z.object({
  type: z.literal('BLACKBOARD_UPDATED'),
  campaign_id: z.string().min(1),
  blackboard_version: z.number().int().nonnegative(),
  directive: DirectiveTypeSchema,
  best_candidate: BestCandidateSchema.nullable(),
  verified_user_facts: z.record(z.string(), z.unknown()).optional(),
  occurred_at: UtcTimestamp,
});

export const TranscriptDeltaEventSchema = z.object({
  type: z.literal('TRANSCRIPT_DELTA'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  speaker: z.enum(['AI', 'COUNTERPARTY', 'USER']),
  text: z.string(),
  is_final: z.boolean(),
  occurred_at: UtcTimestamp,
});

export const FactReportedEventSchema = z.object({
  type: z.literal('FACT_REPORTED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  fact_key: z.string().min(1),
  fact_value: z.unknown(),
  confidence: z.number().min(0).max(1),
  occurred_at: UtcTimestamp,
});

export const LockGrantedEventSchema = z.object({
  type: z.literal('LOCK_GRANTED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  lease_token: z.string().min(1),
  lock_expires_at: UtcTimestamp,
  blackboard_version: z.number().int().nonnegative(),
  occurred_at: UtcTimestamp,
});

export const LockExpiredEventSchema = z.object({
  type: z.literal('LOCK_EXPIRED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  lease_token: z.string().min(1),
  blackboard_version: z.number().int().nonnegative().optional(),
  best_candidate: BestCandidateSchema.nullable().optional(),
  occurred_at: UtcTimestamp,
});

export const HitlEscalatedEventSchema = z.object({
  type: z.literal('HITL_ESCALATED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  missing_fact_keys: z.array(z.string().min(1)).min(1),
  fact_key_hash: z.string().min(1),
  occurred_at: UtcTimestamp,
});

export const HitlRingStartedEventSchema = z.object({
  type: z.literal('HITL_RING_STARTED'),
  campaign_id: z.string().min(1),
  escalation_id: z.string().min(1),
  expires_at: UtcTimestamp,
  occurred_at: UtcTimestamp,
});

export const CallbackScheduledEventSchema = z.object({
  type: z.literal('CALLBACK_SCHEDULED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  fire_at: UtcTimestamp,
  reason: z.string().min(1),
  blackboard_version: z.number().int().nonnegative().optional(),
  occurred_at: UtcTimestamp,
});

export const FanInBarrierSetEventSchema = z.object({
  type: z.literal('FAN_IN_BARRIER_SET'),
  campaign_id: z.string().min(1),
  expires_at: UtcTimestamp,
  pending_call_ids: z.array(z.string().min(1)),
  occurred_at: UtcTimestamp,
});

export const CallCheckpointedEventSchema = z.object({
  type: z.literal('CALL_CHECKPOINTED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  status: CallStatusSchema,
  resume_anchor: ResumeAnchorSchema.nullable(),
  occurred_at: UtcTimestamp,
});

export const CampaignCompletedEventSchema = z.object({
  type: z.literal('CAMPAIGN_COMPLETED'),
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  winning_call_id: z.string().min(1).nullable(),
  blackboard_version: z.number().int().nonnegative().optional(),
  reason: z.string().min(1),
  occurred_at: UtcTimestamp,
});

export const CoordinatorEventSchema = z.discriminatedUnion('type', [
  CampaignCreatedEventSchema,
  BlackboardUpdatedEventSchema,
  TranscriptDeltaEventSchema,
  FactReportedEventSchema,
  LockGrantedEventSchema,
  LockExpiredEventSchema,
  HitlEscalatedEventSchema,
  HitlRingStartedEventSchema,
  CallbackScheduledEventSchema,
  FanInBarrierSetEventSchema,
  CallCheckpointedEventSchema,
  CampaignCompletedEventSchema,
]);
export type CoordinatorEvent = z.infer<typeof CoordinatorEventSchema>;
