import { z } from "zod";

export const VoiceEffectTypeSchema = z.enum([
  "DIAL_CONFERENCE_TARGET",
  "DIAL_TERMINAL_OWNER",
  "DIAL_USER_HITL",
  "BRIDGE_USER_TAKEOVER",
  "DIAL_OWNER_VERIFICATION",
]);
export type VoiceEffectType = z.infer<typeof VoiceEffectTypeSchema>;

export const ONE_ATTEMPT_EFFECTS: ReadonlySet<VoiceEffectType> = new Set([
  "DIAL_OWNER_VERIFICATION",
  "DIAL_USER_HITL",
  "DIAL_TERMINAL_OWNER",
]);

export const DialConferenceTargetPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  conferenceName: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
  twimlUrl: z.string().min(1),
  aiTwimlUrl: z.string().min(1),
  machineDetection: z.enum(["Enable", "DetectMessageEnd"]).optional(),
  asyncAmd: z.boolean().optional(),
  asyncAmdStatusCallback: z.string().min(1).optional(),
});

export const DialUserHitlPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  twimlUrl: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
  timeoutSeconds: z.number().int().positive(),
});

export const DialOwnerPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().min(1),
  twimlUrl: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
});

export const BridgeUserTakeoverPayloadSchema = z.object({
  conferenceName: z.string().min(1),
  to: z.string().min(1),
  from: z.string().min(1),
  statusCallbackUrl: z.string().min(1),
});

export interface ReconcileResult {
  readonly status: "DISPATCHED" | "FAILED" | "UNCERTAIN";
  readonly providerRef: string | null;
  readonly errorMessage: string | null;
}

export interface DispatchSummary {
  readonly claimed: number;
  readonly dispatched: number;
  readonly unresolved: number;
  readonly failed: number;
}
