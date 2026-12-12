import { z } from 'zod';
import {
  BestCandidateSchema,
  CampaignStatusSchema,
  DirectiveTypeSchema,
  NearMissSummarySchema,
} from './blackboard.js';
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

export const HandoffAttemptedEventSchema = z.object({
  type: z.literal('HANDOFF_ATTEMPTED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  handoff_id: z.string().min(1),
  mode: z.enum(['studio', 'tac']),
  outcome: z.enum(['REDIRECTED', 'FAILED', 'COALESCED', 'UNCERTAIN']),
  load_id: z.string().min(1).nullable().optional(),
  load_status: z.string().min(1),
  milestone: z.string().min(1),
  escalation_reason: z.string().min(1),
  occurred_at: UtcTimestamp,
});

export const HandoffResolvedEventSchema = z.object({
  type: z.literal('HANDOFF_RESOLVED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  handoff_id: z.string().min(1),
  dispatcher_outcome: z.enum(['ANSWERED', 'TIMED_OUT', 'FAILED', 'CANCELLED']),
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

export const LockRenewedEventSchema = z.object({
  type: z.literal('LOCK_RENEWED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  lease_token: z.string().min(1),
  lock_expires_at: UtcTimestamp,
  blackboard_version: z.number().int().nonnegative(),
  occurred_at: UtcTimestamp,
});

export const LockReleasedEventSchema = z.object({
  type: z.literal('LOCK_RELEASED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  lease_token: z.string().min(1),
  reason: z.string().min(1),
  blackboard_version: z.number().int().nonnegative(),
  best_candidate: BestCandidateSchema.nullable().optional(),
  occurred_at: UtcTimestamp,
});

export const FactChangedEventSchema = z.object({
  type: z.literal('FACT_CHANGED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  fact_key: z.string().min(1),
  fact_value: z.unknown(),
  caveats: z.array(z.string().min(1)).optional(),
  occurred_at: UtcTimestamp,
});

export const RemoteHoldStartedEventSchema = z.object({
  type: z.literal('REMOTE_HOLD_STARTED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  reason: z.string().min(1).optional(),
  expires_at: UtcTimestamp,
  occurred_at: UtcTimestamp,
});

export const RemoteHoldResumedEventSchema = z.object({
  type: z.literal('REMOTE_HOLD_RESUMED'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  occurred_at: UtcTimestamp,
});

export const TargetOptedOutEventSchema = z.object({
  type: z.literal('TARGET_OPTED_OUT'),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1),
  target_phone: z.string().min(1),
  reason: z.string().min(1),
  occurred_at: UtcTimestamp,
});

export const CampaignNoExactMatchEventSchema = z.object({
  type: z.literal('CAMPAIGN_NO_EXACT_MATCH'),
  campaign_id: z.string().min(1),
  near_misses: z.array(NearMissSummarySchema),
  blackboard_version: z.number().int().nonnegative(),
  occurred_at: UtcTimestamp,
});

export const CoordinatorEventSchema = z.discriminatedUnion('type', [
  CampaignCreatedEventSchema,
  BlackboardUpdatedEventSchema,
  TranscriptDeltaEventSchema,
  FactReportedEventSchema,
  FactChangedEventSchema,
  LockGrantedEventSchema,
  LockRenewedEventSchema,
  LockReleasedEventSchema,
  LockExpiredEventSchema,
  RemoteHoldStartedEventSchema,
  RemoteHoldResumedEventSchema,
  TargetOptedOutEventSchema,
  HitlEscalatedEventSchema,
  HitlRingStartedEventSchema,
  HandoffAttemptedEventSchema,
  HandoffResolvedEventSchema,
  CallbackScheduledEventSchema,
  FanInBarrierSetEventSchema,
  CallCheckpointedEventSchema,
  CampaignNoExactMatchEventSchema,
  CampaignCompletedEventSchema,
]);
export type CoordinatorEvent = z.infer<typeof CoordinatorEventSchema>;
