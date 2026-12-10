import { z } from 'zod';

export const ReportFactToolSchema = z.object({
  tool: z.literal('report_fact'),
  fact_key: z.string().min(1),
  fact_value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  confidence: z.number().min(0).max(1),
  caveat: z.string().min(1).optional(),
});
export type ReportFactToolInput = z.infer<typeof ReportFactToolSchema>;

export const RequestCommitLockToolSchema = z.object({
  tool: z.literal('request_commit_lock'),
  blackboard_version: z.number().int().nonnegative(),
  summary: z.string().min(1),
});
export type RequestCommitLockToolInput = z.infer<typeof RequestCommitLockToolSchema>;

export const ConfirmCommitToolSchema = z.object({
  tool: z.literal('confirm_commit'),
  lease_token: z.string().min(1),
  confirmation_code: z.string().min(1).optional(),
  summary: z.string().min(1),
});
export type ConfirmCommitToolInput = z.infer<typeof ConfirmCommitToolSchema>;

export const EscalateToUserToolSchema = z.object({
  tool: z.literal('escalate_to_user'),
  missing_fact_keys: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1),
});
export type EscalateToUserToolInput = z.infer<typeof EscalateToUserToolSchema>;

export const ScheduleCallbackToolSchema = z.object({
  tool: z.literal('schedule_callback'),
  fire_at: z.string().datetime({ offset: true }),
  reason: z.string().min(1),
});
export type ScheduleCallbackToolInput = z.infer<typeof ScheduleCallbackToolSchema>;

export const SendDtmfToolSchema = z.object({
  tool: z.literal('send_dtmf'),
  digits: z.string().regex(/^[0-9*#wW]+$/, 'DTMF digits must contain only 0-9, *, #, w, W'),
});
export type SendDtmfToolInput = z.infer<typeof SendDtmfToolSchema>;

export const EndCallToolSchema = z.object({
  tool: z.literal('end_call'),
  outcome: z.enum(['COMPLETED', 'DECLINED', 'UNREACHABLE', 'ABORTED']),
  summary: z.string().min(1),
  opted_out: z.boolean().optional(),
});
export type EndCallToolInput = z.infer<typeof EndCallToolSchema>;

export const RenewCommitLockToolSchema = z.object({
  tool: z.literal('renew_commit_lock'),
  lease_token: z.string().min(1),
});
export type RenewCommitLockToolInput = z.infer<typeof RenewCommitLockToolSchema>;

export const ReleaseCommitLockToolSchema = z.object({
  tool: z.literal('release_commit_lock'),
  lease_token: z.string().min(1),
  reason: z.string().min(1),
  updated_facts: z.record(z.string().min(1), z.unknown()).optional(),
});
export type ReleaseCommitLockToolInput = z.infer<typeof ReleaseCommitLockToolSchema>;

export const ConfirmCriticalReadbackToolSchema = z.object({
  tool: z.literal('confirm_critical_readback'),
  field: z.enum(['bol_number', 'seal_number']),
  value: z.string().min(1),
});
export type ConfirmCriticalReadbackToolInput = z.infer<
  typeof ConfirmCriticalReadbackToolSchema
>;

export const EnterRemoteHoldToolSchema = z.object({
  tool: z.literal('enter_remote_hold'),
  reason: z.string().min(1).optional(),
  max_wait_sec: z.number().int().positive().max(180).optional(),
});
export type EnterRemoteHoldToolInput = z.infer<typeof EnterRemoteHoldToolSchema>;

export const CallActorToolCallSchema = z.discriminatedUnion('tool', [
  ReportFactToolSchema,
  RequestCommitLockToolSchema,
  ConfirmCommitToolSchema,
  RenewCommitLockToolSchema,
  ReleaseCommitLockToolSchema,
  EnterRemoteHoldToolSchema,
  ConfirmCriticalReadbackToolSchema,
  EscalateToUserToolSchema,
  ScheduleCallbackToolSchema,
  SendDtmfToolSchema,
  EndCallToolSchema,
]);
export type CallActorToolCall = z.infer<typeof CallActorToolCallSchema>;

export const ActorModeSchema = z.enum([
  'COUNTERPARTY',
  'USER_HITL',
  'INBOUND_TRIAGE',
]);
export type ActorMode = z.infer<typeof ActorModeSchema>;

export const VerifyUserPinToolSchema = z.object({
  tool: z.literal('verify_user_pin'),
  pin: z.string().regex(/^\d{4}$/u, 'PIN must be four digits'),
});
export type VerifyUserPinToolInput = z.infer<typeof VerifyUserPinToolSchema>;

export const CheckUserSwarmsToolSchema = z.object({
  tool: z.literal('check_user_swarms'),
});
export type CheckUserSwarmsToolInput = z.infer<typeof CheckUserSwarmsToolSchema>;

export const ResolveHitlVoiceToolSchema = z.object({
  tool: z.literal('resolve_hitl_voice'),
  facts: z.record(
    z.string().min(1),
    z.union([z.string(), z.number(), z.boolean()]),
  ),
  summary: z.string().min(1),
});
export type ResolveHitlVoiceToolInput = z.infer<
  typeof ResolveHitlVoiceToolSchema
>;

export const RecoverCallbackToolSchema = z.object({
  tool: z.literal('recover_callback'),
  contact_name: z.string().min(1).optional(),
  reference_id: z.string().min(1).optional(),
  topic: z.string().min(1).optional(),
});
export type RecoverCallbackToolInput = z.infer<typeof RecoverCallbackToolSchema>;

export const StartVoiceLaunchToolSchema = z.object({
  tool: z.literal('start_voice_launch'),
  goal: z.string().min(1),
  targets: z.array(z.string().min(1)).min(1),
  confirmed: z.boolean(),
});
export type StartVoiceLaunchToolInput = z.infer<
  typeof StartVoiceLaunchToolSchema
>;

export const InboundTriageToolCallSchema = z.discriminatedUnion('tool', [
  VerifyUserPinToolSchema,
  CheckUserSwarmsToolSchema,
  ResolveHitlVoiceToolSchema,
  RecoverCallbackToolSchema,
  StartVoiceLaunchToolSchema,
]);
export type InboundTriageToolCall = z.infer<
  typeof InboundTriageToolCallSchema
>;
