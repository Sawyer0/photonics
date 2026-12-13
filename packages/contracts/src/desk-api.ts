import { z } from "zod";
import {
  DeskMessageAuthorSchema,
  DeskMessageSchema,
  DispatcherSchema,
  DispatcherShiftStateSchema,
  DriverSchema,
  EscalationQueueItemSchema,
} from "./desk.js";

export const ActiveDeskCallSchema = z.object({
  dispatcher_id: z.string().min(1),
  call_id: z.string().min(1),
});
export type ActiveDeskCall = z.infer<typeof ActiveDeskCallSchema>;

export const DeskQueueResponseSchema = z.object({
  on_shift: z.array(DispatcherSchema),
  active_calls: z.array(ActiveDeskCallSchema),
  items: z.array(EscalationQueueItemSchema),
});
export type DeskQueueResponse = z.infer<typeof DeskQueueResponseSchema>;

export const TakeQueueItemRequestSchema = z.object({
  dispatcher_id: z.string().min(1),
});
export type TakeQueueItemRequest = z.infer<typeof TakeQueueItemRequestSchema>;

export const TakeQueueItemResponseSchema = z.object({
  item: EscalationQueueItemSchema,
  dispatcher: DispatcherSchema,
});
export type TakeQueueItemResponse = z.infer<typeof TakeQueueItemResponseSchema>;

export const ReassignQueueItemRequestSchema = z.object({
  dispatcher_id: z.string().min(1).optional(),
  lane: z.string().min(1).optional(),
});
export type ReassignQueueItemRequest = z.infer<typeof ReassignQueueItemRequestSchema>;

export const ReassignQueueItemResponseSchema = z.object({
  item: EscalationQueueItemSchema,
  dispatcher: DispatcherSchema.nullable(),
});
export type ReassignQueueItemResponse = z.infer<typeof ReassignQueueItemResponseSchema>;

export const CallbackQueueItemRequestSchema = z.object({
  fire_at: z.string().datetime({ offset: true }).optional(),
});
export type CallbackQueueItemRequest = z.infer<typeof CallbackQueueItemRequestSchema>;

export const CallbackQueueItemResponseSchema = z.object({
  item: EscalationQueueItemSchema,
});
export type CallbackQueueItemResponse = z.infer<typeof CallbackQueueItemResponseSchema>;

export const PostDeskMessageRequestSchema = z.object({
  author: DeskMessageAuthorSchema,
  body: z.string().min(1).max(2000),
});
export type PostDeskMessageRequest = z.infer<typeof PostDeskMessageRequestSchema>;

export const DeskThreadResponseSchema = z.object({
  item_id: z.string().min(1),
  messages: z.array(DeskMessageSchema),
});
export type DeskThreadResponse = z.infer<typeof DeskThreadResponseSchema>;

export const CreateDriverRequestSchema = z.object({
  phone: z.string().min(1),
  display_name: z.string().min(1),
  carrier: z.string().min(1).optional(),
  load_id: z.string().min(1).optional(),
  lane: z.string().min(1).optional(),
});
export type CreateDriverRequest = z.infer<typeof CreateDriverRequestSchema>;

export const DriverRosterResponseSchema = z.object({
  drivers: z.array(DriverSchema),
});
export type DriverRosterResponse = z.infer<typeof DriverRosterResponseSchema>;

export const DispatcherListResponseSchema = z.object({
  dispatchers: z.array(DispatcherSchema),
});
export type DispatcherListResponse = z.infer<typeof DispatcherListResponseSchema>;

export const ShiftToggleRequestSchema = z.object({
  state: DispatcherShiftStateSchema,
});
export type ShiftToggleRequest = z.infer<typeof ShiftToggleRequestSchema>;

export const ShiftToggleResponseSchema = z.object({
  dispatcher: DispatcherSchema,
  retargeted_items: z.number().int().nonnegative(),
});
export type ShiftToggleResponse = z.infer<typeof ShiftToggleResponseSchema>;
