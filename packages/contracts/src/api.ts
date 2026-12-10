import { z } from 'zod';
import {
  CampaignStatusSchema,
  NearMissSummarySchema,
  SharedBlackboardSchema,
} from './blackboard.js';
import {
  CampaignSpecSchema,
  CommitAuthoritySchema,
  ExtractFieldSchema,
  FanInModeSchema,
  HitlPolicySchema,
  TargetSpecSchema,
} from './campaign-spec.js';
import { CallCheckpointSchema } from './checkpoint.js';
import { CoordinatorEventSchema } from './events.js';

export const CreateSwarmRequestSchema = z.object({
  plugin_id: z.string().min(1),
  goal: z.string().min(1),
  targets: z.array(TargetSpecSchema).min(1),
  hitl_policy: HitlPolicySchema.optional(),
  verified_user_facts: z.record(z.string(), z.unknown()).optional(),
  stt_hints: z.array(z.string().min(1)).max(10).optional(),
  extract_fields: z.array(ExtractFieldSchema).optional(),
  max_concurrency: z.number().int().positive().max(20).optional(),
  fan_in_mode: FanInModeSchema.optional(),
  commit_authority: CommitAuthoritySchema.optional(),
  fan_in_barrier_sec: z.number().int().positive().optional(),
});
export type CreateSwarmRequest = z.infer<typeof CreateSwarmRequestSchema>;

export const CreateSwarmResponseSchema = z.object({
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  spec: CampaignSpecSchema,
  pin: z.string().regex(/^\d{4}$/).optional(),
});
export type CreateSwarmResponse = z.infer<typeof CreateSwarmResponseSchema>;

export const InjectFactsRequestSchema = z.object({
  facts: z.record(z.string().min(1), z.unknown()),
  source: z.enum(['USER_UI', 'SMS', 'CALL']).default('USER_UI'),
});
export type InjectFactsRequest = z.infer<typeof InjectFactsRequestSchema>;

export const InjectFactsResponseSchema = z.object({
  campaign_id: z.string().min(1),
  blackboard_version: z.number().int().nonnegative(),
  verified_user_facts: z.record(z.string(), z.unknown()),
});
export type InjectFactsResponse = z.infer<typeof InjectFactsResponseSchema>;

export const ApproveCandidateRequestSchema = z.object({
  target_call_id: z.string().min(1),
});
export type ApproveCandidateRequest = z.infer<typeof ApproveCandidateRequestSchema>;

export const ApproveNearMissRequestSchema = z.object({
  target_call_id: z.string().min(1),
  constraint_field: z.string().min(1),
});
export type ApproveNearMissRequest = z.infer<typeof ApproveNearMissRequestSchema>;

export const ApproveNearMissResponseSchema = z.object({
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  blackboard_version: z.number().int().nonnegative(),
});
export type ApproveNearMissResponse = z.infer<
  typeof ApproveNearMissResponseSchema
>;

export const SwarmStatusResponseSchema = z.object({
  blackboard: SharedBlackboardSchema,
  spec: CampaignSpecSchema,
  calls: z.array(CallCheckpointSchema),
  near_misses: z.array(NearMissSummarySchema).default([]),
  events: z.array(CoordinatorEventSchema).default([]),
});
export type SwarmStatusResponse = z.infer<typeof SwarmStatusResponseSchema>;

export const RecentCampaignSummarySchema = z.object({
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  plugin_id: z.string().min(1),
  goal: z.string().min(1),
  active_call_count: z.number().int().nonnegative(),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type RecentCampaignSummary = z.infer<typeof RecentCampaignSummarySchema>;

export const ListSwarmsResponseSchema = z.object({
  swarms: z.array(RecentCampaignSummarySchema).max(20),
});
export type ListSwarmsResponse = z.infer<typeof ListSwarmsResponseSchema>;

export const WsTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  expires_at: z.string().datetime({ offset: true }),
});
export type WsTicketResponse = z.infer<typeof WsTicketResponseSchema>;
