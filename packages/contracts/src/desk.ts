import { z } from "zod";

/** A phone number that has already been normalized to E.164. */
export const E164PhoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{1,14}$/, "Expected an E.164 phone number");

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
  desk_endpoint_id: z.string().min(1),
  cell_endpoint_id: z.string().min(1).nullable(),
  active_call_id: z.string().min(1).nullable(),
  shift_state: DispatcherShiftStateSchema.nullable(),
});
export type Dispatcher = z.infer<typeof DispatcherSchema>;

export const DriverSchema = z.object({
  id: z.string().min(1),
  phone_e164: E164PhoneSchema,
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
  timeout_count: z.number().int().nonnegative(),
  wait_seconds: z.number().int().nonnegative(),
  position: z.number().int().positive().nullable(),
});
export type EscalationQueueItem = z.infer<typeof EscalationQueueItemSchema>;

export const DeskMessageSchema = z.object({
  id: z.string().min(1),
  queue_item_id: z.string().min(1),
  author: DeskMessageAuthorSchema,
  body: z.string().min(1).max(2000),
  relay_outcome: z.string().min(1).nullable(),
  created_at: z.string().datetime({ offset: true }),
});
export type DeskMessage = z.infer<typeof DeskMessageSchema>;
