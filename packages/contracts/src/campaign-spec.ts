import { z } from 'zod';

export const HardConstraintOperatorSchema = z.enum([
  'lte',
  'gte',
  'eq',
  'neq',
  'in',
  'contains',
  'before',
  'after',
]);
export type HardConstraintOperator = z.infer<typeof HardConstraintOperatorSchema>;

export const HardConstraintValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type HardConstraintValue = z.infer<typeof HardConstraintValueSchema>;

export const HardConstraintSchema = z.object({
  field: z.string().min(1),
  operator: HardConstraintOperatorSchema,
  value: HardConstraintValueSchema,
  unit: z.string().min(1).optional(),
});
export type HardConstraint = z.infer<typeof HardConstraintSchema>;

export const RankingDirectionSchema = z.enum(['asc', 'desc']);
export type RankingDirection = z.infer<typeof RankingDirectionSchema>;

export const RankingRuleSchema = z.object({
  field: z.string().min(1),
  direction: RankingDirectionSchema,
  weight: z.number().positive(),
});
export type RankingRule = z.infer<typeof RankingRuleSchema>;

export const HitlPolicySchema = z.object({
  ring_timeout_ms: z.number().int().positive().default(14000),
  coalesce_window_ms: z.number().int().nonnegative().default(2000),
  sms_fallback: z.boolean().default(true),
  user_phone: z.string().min(1).optional(),
});
export type HitlPolicy = z.infer<typeof HitlPolicySchema>;

export const TargetSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  phone: z.string().min(1),
  timezone: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type TargetSpec = z.infer<typeof TargetSpecSchema>;

export const FanInModeSchema = z.enum([
  'FIRST_MATCH',
  'COLLECT_AND_RANK',
  'INFO_ONLY',
]);
export type FanInMode = z.infer<typeof FanInModeSchema>;

export const CommitAuthoritySchema = z.enum([
  'AUTO_COMMIT',
  'REQUIRE_USER_APPROVAL',
  'READ_ONLY',
]);
export type CommitAuthority = z.infer<typeof CommitAuthoritySchema>;

export const ValueFormatSchema = z.enum([
  'currency_usd',
  'time_24h',
  'duration_min',
  'number',
  'iso_datetime',
  'boolean',
  'string',
]);
export type ValueFormat = z.infer<typeof ValueFormatSchema>;

export const ExtractFieldSchema = z.object({
  key: z.string().min(1),
  required: z.boolean().default(true),
  value_format: ValueFormatSchema.optional(),
  unit_note: z.string().min(1).optional(),
});
export type ExtractField = z.infer<typeof ExtractFieldSchema>;

export const CampaignSpecSchema = z.object({
  campaign_id: z.string().min(1),
  plugin_id: z.string().min(1),
  goal: z.string().min(1),
  raw_goal: z.string().min(1).optional(),
  stt_hints: z.array(z.string().min(1)).max(10).optional(),
  extract_fields: z.array(ExtractFieldSchema).optional(),
  hard_constraints: z.array(HardConstraintSchema),
  ranking_rules: z.array(RankingRuleSchema),
  hitl_policy: HitlPolicySchema,
  targets: z.array(TargetSpecSchema).min(1),
  verified_user_facts: z.record(z.string(), z.unknown()).optional(),
  max_concurrency: z.number().int().positive().max(20).default(5),
  fan_in_mode: FanInModeSchema.default('FIRST_MATCH'),
  commit_authority: CommitAuthoritySchema.default('AUTO_COMMIT'),
  fan_in_barrier_sec: z.number().int().positive().optional(),
  twilio_from_number: z.string().min(1).optional(),
});
export type CampaignSpec = z.infer<typeof CampaignSpecSchema>;
