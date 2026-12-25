import type {
  CallCheckpoint,
  CampaignStatus,
  FreightMilestone,
  SharedBlackboard,
} from "@swarm-voice/contracts";
import type { VoiceSession } from "./voice-session.js";

export interface CallbackCandidateView {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly targetName: string;
  readonly status: CampaignStatus;
  readonly goal: string;
}

export interface CallbackRecoveryView {
  readonly kind: "NONE" | "AMBIGUOUS" | "CLOSED" | "UNIQUE";
  readonly candidates: readonly CallbackCandidateView[];
  readonly checkpoint?: CallCheckpoint;
  readonly blackboard?: SharedBlackboard;
  readonly goal?: string;
  readonly hardConstraints?: readonly string[];
  readonly pluginId?: string;
  readonly sttHints?: readonly string[];
  readonly milestone?: FreightMilestone;
}

export interface PinVerificationView {
  readonly verified: boolean;
  readonly locked: boolean;
}

export interface AuthorizedSwarmStatusView {
  readonly campaignId: string;
  readonly status: string;
  readonly bestCandidateName: string | null;
  readonly winnerCallId: string | null;
  readonly confirmationRef: string | null;
  readonly openHitlCount: number;
}

export interface HitlResolutionView {
  readonly resolved: boolean;
  readonly reason: string;
}

export interface VoiceLaunchRequestView {
  readonly goal: string;
  readonly targets: readonly string[];
  readonly confirmed: boolean;
}

export interface VoiceLaunchResultView {
  readonly accepted: boolean;
  readonly reason: string;
}

/** What the agent knows about the caller before the first turn. */
export interface CallerDriverProfileView {
  readonly kind: "KNOWN" | "UNKNOWN" | "AMBIGUOUS";
  readonly displayName: string;
  readonly carrier: string | null;
  readonly loadId: string | null;
  readonly lane: string | null;
}

/**
 * Narrow adapter surface for inbound triage actors. The server-side
 * implementation owns database access, PIN state, callback searching, and
 * coordinator commands; `modules/call-actor/` only sees typed async results.
 */
export interface InboundTriagePort {
  resolveCallerProfile(): Promise<CallerDriverProfileView>;
  recoverCallback(hints: {
    readonly contactName?: string;
    readonly referenceId?: string;
    readonly topic?: string;
  }): Promise<CallbackRecoveryView>;
  verifyCampaignPin(pin: string): Promise<PinVerificationView>;
  getAuthorizedSwarmStatus(): Promise<AuthorizedSwarmStatusView | null>;
  resolveHitlVoice(
    facts: Readonly<Record<string, string | number | boolean>>,
    summary: string,
  ): Promise<HitlResolutionView>;
  startVoiceLaunch(
    request: VoiceLaunchRequestView,
  ): Promise<VoiceLaunchResultView>;
}

export interface CounterpartyRebindBinding {
  readonly checkpoint: CallCheckpoint;
  readonly blackboard: SharedBlackboard;
  readonly goal: string;
  readonly hardConstraints: readonly string[];
  readonly sttHints: readonly string[];
  readonly pluginId?: string;
  readonly milestone?: FreightMilestone;
}

export type CounterpartyActorFactory = (
  binding: CounterpartyRebindBinding,
  session: VoiceSession,
) => RebindableVoiceActor;

/** Transport-neutral control surface for an actor a triage session rebinds to. */
export interface RebindableVoiceActor {
  tickTimers(): void;
  close(): void;
  onAmdHumanDetected(): void;
  enterNoteTakerMode?(binding: { postNote(body: string): Promise<void> }): void;
  stopNoteTaker?(): Promise<void>;
}
