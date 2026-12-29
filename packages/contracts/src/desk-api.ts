import { z } from "zod";
import {
  CheckinRoundSchema,
  DeskFollowupItemSchema,
  DeskMessageAuthorSchema,
  DeskMessageSchema,
  DispatcherSchema,
  DispatcherShiftStateSchema,
  DriverSchema,
  EscalationQueueItemSchema,
} from "./desk.js";
import { CallStatusSchema } from "./checkpoint.js";
import { FreightMilestoneSchema } from "./freight.js";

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

export const JoinQueueItemRequestSchema = z.object({
  dispatcher_id: z.string().min(1),
});
export type JoinQueueItemRequest = z.infer<typeof JoinQueueItemRequestSchema>;

export const JoinQueueItemResponseSchema = z.object({
  item: EscalationQueueItemSchema,
  dispatcher: DispatcherSchema,
  token: z.string().min(1),
  identity: z.string().min(1),
});
export type JoinQueueItemResponse = z.infer<typeof JoinQueueItemResponseSchema>;

export const LeaveQueueItemRequestSchema = z.object({
  dispatcher_id: z.string().min(1),
});
export type LeaveQueueItemRequest = z.infer<typeof LeaveQueueItemRequestSchema>;

export const LeaveQueueItemResponseSchema = z.object({
  item: EscalationQueueItemSchema,
  dispatcher: DispatcherSchema,
});
export type LeaveQueueItemResponse = z.infer<typeof LeaveQueueItemResponseSchema>;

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

export const CreateDispatcherRequestSchema = z.object({
  display_name: z.string().trim().min(1).max(80),
  user_key: z.string().trim().min(1).max(80).optional(),
  lane_set: z.array(z.string().trim().min(1)).optional(),
});
export type CreateDispatcherRequest = z.infer<typeof CreateDispatcherRequestSchema>;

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
});
export type ShiftToggleResponse = z.infer<typeof ShiftToggleResponseSchema>;

export const ActiveCheckinRoundResponseSchema = z.object({
  round: CheckinRoundSchema.nullable(),
});
export type ActiveCheckinRoundResponse = z.infer<typeof ActiveCheckinRoundResponseSchema>;

export const StartCheckinRoundRequestSchema = z.object({
  milestone: FreightMilestoneSchema.default("in_transit"),
  driver_ids: z.array(z.string().min(1)).min(1).optional(),
});
export type StartCheckinRoundRequest = z.infer<typeof StartCheckinRoundRequestSchema>;

export const StartCheckinRoundResponseSchema = z.object({
  round: CheckinRoundSchema,
  already_active: z.boolean(),
});
export type StartCheckinRoundResponse = z.infer<typeof StartCheckinRoundResponseSchema>;

export const RelayToCallsRequestSchema = z.object({
  target_call_ids: z.array(z.string().min(1)).min(1),
  message: z.string().trim().min(1).max(500),
});
export type RelayToCallsRequest = z.infer<typeof RelayToCallsRequestSchema>;

export const RelayToCallsResponseSchema = z.object({
  relayed_call_ids: z.array(z.string().min(1)),
  skipped_call_ids: z.array(z.string().min(1)),
});
export type RelayToCallsResponse = z.infer<typeof RelayToCallsResponseSchema>;

export const EndRoundCallResponseSchema = z.object({
  target_call_id: z.string().min(1),
  ended: z.boolean(),
  status: CallStatusSchema,
});
export type EndRoundCallResponse = z.infer<typeof EndRoundCallResponseSchema>;

export const DeskFollowupsResponseSchema = z.object({
  callbacks: z.array(DeskFollowupItemSchema),
  voicemails: z.array(DeskFollowupItemSchema),
});
export type DeskFollowupsResponse = z.infer<typeof DeskFollowupsResponseSchema>;

export const CancelFollowupResponseSchema = z.object({
  id: z.string().min(1),
  cancelled: z.boolean(),
});
export type CancelFollowupResponse = z.infer<typeof CancelFollowupResponseSchema>;
