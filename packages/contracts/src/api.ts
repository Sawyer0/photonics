import { z } from 'zod';
import { CampaignStatusSchema, SharedBlackboardSchema } from './blackboard.js';
import { CampaignSpecSchema, HitlPolicySchema, TargetSpecSchema } from './campaign-spec.js';
import { CallCheckpointSchema } from './checkpoint.js';

export const CreateSwarmRequestSchema = z.object({
  plugin_id: z.string().min(1),
  goal: z.string().min(1),
  targets: z.array(TargetSpecSchema).min(1),
  hitl_policy: HitlPolicySchema.optional(),
  verified_user_facts: z.record(z.string(), z.unknown()).optional(),
  stt_hints: z.array(z.string().min(1)).max(10).optional(),
  max_concurrency: z.number().int().positive().max(20).optional(),
});
export type CreateSwarmRequest = z.infer<typeof CreateSwarmRequestSchema>;

export const CreateSwarmResponseSchema = z.object({
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  spec: CampaignSpecSchema,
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

export const SwarmStatusResponseSchema = z.object({
  blackboard: SharedBlackboardSchema,
  calls: z.array(CallCheckpointSchema),
});
export type SwarmStatusResponse = z.infer<typeof SwarmStatusResponseSchema>;

export const WsTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  expires_at: z.string().datetime({ offset: true }),
});
export type WsTicketResponse = z.infer<typeof WsTicketResponseSchema>;
