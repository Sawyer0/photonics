import { z } from "zod";
import { CallStatusSchema } from "./checkpoint.js";
import { FreightMilestoneSchema } from "./freight.js";

/** A phone number that has already been normalized to E.164. */
export const E164PhoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{1,14}$/, "Expected an E.164 phone number");

/** A virtual browser WebRTC line endpoint for sandbox/judge testing. */
export const BrowserLineEndpointSchema = z
  .string()
  .regex(/^client:browser-line-\d{1,2}$/, "Expected client:browser-line-<N>");

/** Any supported driver voice endpoint: PSTN E.164 phone or browser line. */
export const DriverEndpointSchema = z.union([
  E164PhoneSchema,
  BrowserLineEndpointSchema,
]);

/** Whether a dispatcher is reachable right now. */
export const DispatcherShiftStateSchema = z.enum(["ON_SHIFT", "OFF_SHIFT", "BREAK"]);
export type DispatcherShiftState = z.infer<typeof DispatcherShiftStateSchema>;

/** RED is equipment and safety; AMBER is commercial and paperwork. */
export const EscalationSeveritySchema = z.enum(["RED", "AMBER"]);
export type EscalationSeverity = z.infer<typeof EscalationSeveritySchema>;

/** One queue row owns the lifecycle; handoff attempts hang off it. */
export const EscalationQueueStateSchema = z.enum(["QUEUED", "CLAIMED", "CLOSED"]);
export type EscalationQueueState = z.infer<typeof EscalationQueueStateSchema>;

export const DeskMessageAuthorSchema = z.enum(["AGENT", "DISPATCHER"]);
export type DeskMessageAuthor = z.infer<typeof DeskMessageAuthorSchema>;

export const DispatcherSchema = z.object({
  id: z.string().min(1),
  user_key: z.string().min(1),
  display_name: z.string().min(1),
  lane_set: z.array(z.string().min(1)),
  active_call_id: z.string().min(1).nullable(),
  shift_state: DispatcherShiftStateSchema.nullable(),
});
export type Dispatcher = z.infer<typeof DispatcherSchema>;

export const DriverSchema = z.object({
  id: z.string().min(1),
  phone_e164: DriverEndpointSchema,
  display_name: z.string().min(1),
  carrier: z.string().min(1).nullable(),
  load_id: z.string().min(1).nullable(),
  lane: z.string().min(1).nullable(),
});
export type Driver = z.infer<typeof DriverSchema>;

export const EscalationQueueItemSchema = z.object({
  id: z.string().min(1),
  call_id: z.string().min(1),
  load_id: z.string().min(1).nullable(),
  driver_id: z.string().min(1).nullable(),
  driver_name: z.string().min(1).nullable(),
  reason: z.string().min(1),
  summary: z.string().min(1).nullable(),
  severity: EscalationSeveritySchema,
  state: EscalationQueueStateSchema,
  arrived_at: z.string().datetime({ offset: true }),
  claimed_by: z.string().min(1).nullable(),
  claimed_at: z.string().datetime({ offset: true }).nullable(),
  wait_seconds: z.number().int().nonnegative(),
  position: z.number().int().positive().nullable(),
});
export type EscalationQueueItem = z.infer<typeof EscalationQueueItemSchema>;

export const DeskMessageDeliverySchema = z.enum(["voice", "sms", "note_only"]);
export type DeskMessageDelivery = z.infer<typeof DeskMessageDeliverySchema>;

export const DeskMessageSchema = z.object({
  id: z.string().min(1),
  queue_item_id: z.string().min(1),
  author: DeskMessageAuthorSchema,
  body: z.string().min(1).max(2000),
  created_at: z.string().datetime({ offset: true }),
  delivered_via: DeskMessageDeliverySchema.optional(),
});
export type DeskMessage = z.infer<typeof DeskMessageSchema>;

export const DeskFollowupKindSchema = z.enum(["callback", "voicemail"]);
export type DeskFollowupKind = z.infer<typeof DeskFollowupKindSchema>;

export const DeskFollowupStatusSchema = z.enum(["PENDING", "COMPLETED", "CANCELLED"]);
export type DeskFollowupStatus = z.infer<typeof DeskFollowupStatusSchema>;

export const DeskFollowupItemSchema = z.object({
  id: z.string().min(1),
  kind: DeskFollowupKindSchema,
  driver_id: z.string().min(1).nullable(),
  driver_name: z.string().min(1),
  phone_e164: z.string().min(1),
  load_id: z.string().min(1).nullable(),
  campaign_id: z.string().min(1),
  target_call_id: z.string().min(1).nullable(),
  status: DeskFollowupStatusSchema,
  scheduled_at: z.string().datetime({ offset: true }).nullable(),
  occurred_at: z.string().datetime({ offset: true }),
  summary: z.string().min(1),
});
export type DeskFollowupItem = z.infer<typeof DeskFollowupItemSchema>;

export const CheckinRoundTargetSchema = z.object({
  driver_id: z.string().min(1),
  driver_name: z.string().min(1),
  phone_e164: DriverEndpointSchema,
  target_call_id: z.string().min(1),
  call_status: CallStatusSchema,
});
export type CheckinRoundTarget = z.infer<typeof CheckinRoundTargetSchema>;

export const CheckinRoundSchema = z.object({
  id: z.string().min(1),
  campaign_id: z.string().min(1),
  milestone: FreightMilestoneSchema,
  created_at: z.string().datetime({ offset: true }),
  targets: z.array(CheckinRoundTargetSchema),
});
export type CheckinRound = z.infer<typeof CheckinRoundSchema>;
