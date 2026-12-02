import { z } from 'zod';

export const DirectiveTypeSchema = z.enum([
  'CONTINUE',
  'PIVOT_NEGOTIATION',
  'HOLD',
  'ABORT_CALL',
  'COMMIT_LOCKED',
  'CAMPAIGN_DONE',
]);
export type DirectiveType = z.infer<typeof DirectiveTypeSchema>;

export const CampaignStatusSchema = z.enum([
  'PENDING',
  'ACTIVE',
  'LOCKED',
  'BOOKED',
  'FAILED',
  'CANCELLED',
]);
export type CampaignStatus = z.infer<typeof CampaignStatusSchema>;

export const BestCandidateSchema = z.object({
  target_call_id: z.string().min(1),
  target_name: z.string().min(1),
  score: z.number(),
  facts: z.record(z.string(), z.unknown()),
  updated_at: z.string().datetime({ offset: true }),
});
export type BestCandidate = z.infer<typeof BestCandidateSchema>;

export const LockStateSchema = z.object({
  status: z.enum(['UNLOCKED', 'LOCKED']),
  holder_call_id: z.string().min(1).optional(),
  lease_token: z.string().min(1).optional(),
  lock_expires_at: z.string().datetime({ offset: true }).optional(),
});
export type LockState = z.infer<typeof LockStateSchema>;

export const SharedBlackboardSchema = z.object({
  campaign_id: z.string().min(1),
  status: CampaignStatusSchema,
  blackboard_version: z.number().int().nonnegative(),
  directive: DirectiveTypeSchema,
  best_candidate: BestCandidateSchema.nullable(),
  lock_state: LockStateSchema,
  verified_user_facts: z.record(z.string(), z.unknown()),
  active_call_count: z.number().int().nonnegative(),
  updated_at: z.string().datetime({ offset: true }),
});
export type SharedBlackboard = z.infer<typeof SharedBlackboardSchema>;
