import { z } from 'zod';

export const ReportFactToolSchema = z.object({
  tool: z.literal('report_fact'),
  fact_key: z.string().min(1),
  fact_value: z.union([z.string(), z.number(), z.boolean()]),
  confidence: z.number().min(0).max(1),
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
});
export type EndCallToolInput = z.infer<typeof EndCallToolSchema>;

export const CallActorToolCallSchema = z.discriminatedUnion('tool', [
  ReportFactToolSchema,
  RequestCommitLockToolSchema,
  ConfirmCommitToolSchema,
  EscalateToUserToolSchema,
  ScheduleCallbackToolSchema,
  SendDtmfToolSchema,
  EndCallToolSchema,
]);
export type CallActorToolCall = z.infer<typeof CallActorToolCallSchema>;
