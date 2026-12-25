export interface DialConferenceTargetOptions {
  readonly to: string;
  readonly from: string;
  readonly conferenceName: string;
  readonly statusCallbackUrl: string;
  readonly twimlUrl: string;
  readonly machineDetection?: 'Enable' | 'DetectMessageEnd';
  readonly asyncAmd?: boolean;
  readonly asyncAmdStatusCallback?: string;
}

export interface AttachAiParticipantOptions {
  readonly conferenceName: string;
  readonly from: string;
  readonly twimlUrl: string;
  readonly statusCallbackUrl: string;
}

export interface SetParticipantHoldOptions {
  readonly conferenceSid: string;
  readonly callSid: string;
  readonly hold: boolean;
  readonly holdUrl?: string;
}

export interface SetParticipantMutedOptions {
  readonly conferenceSid: string;
  readonly callSid: string;
  readonly muted: boolean;
}

export interface BridgeUserTakeoverOptions {
  readonly conferenceName: string;
  readonly userEndpoint: string;
  readonly from: string;
  readonly statusCallbackUrl: string;
}

export interface DisconnectParticipantOptions {
  readonly conferenceSid: string;
  readonly callSid: string;
}

export interface DialUserHitlOptions {
  readonly to: string;
  readonly from: string;
  readonly twimlUrl: string;
  readonly statusCallbackUrl: string;
  readonly timeoutSeconds: number;
}

export interface SendSmsOptions {
  readonly to: string;
  readonly from: string;
  readonly body: string;
}

export interface RedirectCallOptions {
  readonly callSid: string;
  readonly twiml: string;
}

export interface ConferenceParticipant {
  readonly callSid: string;
  readonly to: string | null;
}

export interface ListParticipantsOptions {
  readonly conferenceSid: string;
}

export interface DialCallResult {
  readonly callSid: string;
}

export interface CallSnapshot {
  readonly callSid: string;
  readonly status: string;
  /** Provider-side last update, used to detect whether a redirect landed. */
  readonly updatedAtMs?: number;
}

export interface ParticipantCallResult {
  readonly callSid: string;
}

export interface SendSmsResult {
  readonly messageSid: string;
}

export interface TwilioGateway {
  dialConferenceTarget(options: DialConferenceTargetOptions): Promise<DialCallResult>;
  attachAiParticipant(options: AttachAiParticipantOptions): Promise<ParticipantCallResult>;
  setParticipantHold(options: SetParticipantHoldOptions): Promise<void>;
  bridgeUserTakeover(options: BridgeUserTakeoverOptions): Promise<ParticipantCallResult>;
  disconnectParticipant(options: DisconnectParticipantOptions): Promise<void>;
  dialUserHitl(options: DialUserHitlOptions): Promise<DialCallResult>;
  cancelCall(callSid: string): Promise<void>;
  redirectCall(options: RedirectCallOptions): Promise<void>;
  listConferenceParticipants(
    options: ListParticipantsOptions,
  ): Promise<readonly ConferenceParticipant[]>;
  sendSms(options: SendSmsOptions): Promise<SendSmsResult>;
  mintVoiceToken(identity: string): Promise<string>;
  setParticipantMuted(options: SetParticipantMutedOptions): Promise<void>;
  completeConference(conferenceSid: string): Promise<void>;
  /**
   * Reads the provider's current view of a call so an ambiguous redirect
   * failure can be reconciled before its idempotency claim is released.
   */
  fetchCall?(callSid: string): Promise<CallSnapshot>;
}
