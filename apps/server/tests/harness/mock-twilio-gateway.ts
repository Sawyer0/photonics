import type {
  AttachAiParticipantOptions,
  BridgeUserTakeoverOptions,
  CallSnapshot,
  ConferenceParticipant,
  DialCallResult,
  DialConferenceTargetOptions,
  DialUserHitlOptions,
  DisconnectParticipantOptions,
  ListParticipantsOptions,
  ParticipantCallResult,
  RedirectCallOptions,
  SendSmsOptions,
  SendSmsResult,
  SetParticipantHoldOptions,
  SetParticipantMutedOptions,
  TwilioGateway,
} from "../../src/infra/twilio/twilio-gateway.js";

export interface RecordedOutboundCall {
  readonly to: string;
  readonly from: string;
  readonly url: string;
  readonly callSid: string;
}

export interface RecordedSms {
  readonly to: string;
  readonly from: string;
  readonly body: string;
  readonly messageSid: string;
}

export interface RecordedHoldChange {
  readonly conferenceSid: string;
  readonly callSid: string;
  readonly hold: boolean;
}

export interface RecordedMuteChange {
  readonly conferenceSid: string;
  readonly callSid: string;
  readonly muted: boolean;
}

export interface RecordedRedirect {
  readonly callSid: string;
  readonly twiml: string;
}

export class MockTwilioGateway implements TwilioGateway {
  public readonly outboundCalls: RecordedOutboundCall[] = [];
  public readonly sentSms: RecordedSms[] = [];
  public readonly holdChanges: RecordedHoldChange[] = [];
  public readonly muteChanges: RecordedMuteChange[] = [];
  public readonly completedConferences: string[] = [];
  public readonly cancelledCalls: string[] = [];
  public readonly redirectedCalls: RecordedRedirect[] = [];
  public readonly conferenceParticipants: ConferenceParticipant[] = [];
  public callStatus = 'in-progress';
  public callUpdatedAtMs: number | undefined;
  private seq = 0;

  private nextSid(prefix: string): string {
    this.seq += 1;
    return `${prefix}_MOCK_${String(this.seq).padStart(4, "0")}`;
  }

  public async dialConferenceTarget(
    options: DialConferenceTargetOptions,
  ): Promise<DialCallResult> {
    const callSid = this.nextSid("CA");
    this.outboundCalls.push({
      to: options.to,
      from: options.from,
      url: options.twimlUrl,
      callSid,
    });
    return { callSid };
  }

  public async attachAiParticipant(
    options: AttachAiParticipantOptions,
  ): Promise<ParticipantCallResult> {
    const callSid = this.nextSid("CA");
    this.outboundCalls.push({
      to: `app:${options.conferenceName}`,
      from: options.from,
      url: options.twimlUrl,
      callSid,
    });
    return { callSid };
  }

  public async setParticipantHold(options: SetParticipantHoldOptions): Promise<void> {
    this.holdChanges.push({
      conferenceSid: options.conferenceSid,
      callSid: options.callSid,
      hold: options.hold,
    });
  }

  public async setParticipantMuted(options: SetParticipantMutedOptions): Promise<void> {
    this.muteChanges.push({
      conferenceSid: options.conferenceSid,
      callSid: options.callSid,
      muted: options.muted,
    });
  }

  public async completeConference(conferenceSid: string): Promise<void> {
    this.completedConferences.push(conferenceSid);
  }

  public async bridgeUserTakeover(
    options: BridgeUserTakeoverOptions,
  ): Promise<ParticipantCallResult> {
    const callSid = this.nextSid("CA");
    this.outboundCalls.push({
      to: options.userEndpoint,
      from: options.from,
      url: options.statusCallbackUrl,
      callSid,
    });
    return { callSid };
  }

  public async disconnectParticipant(_options: DisconnectParticipantOptions): Promise<void> {}

  public async dialUserHitl(options: DialUserHitlOptions): Promise<DialCallResult> {
    const callSid = this.nextSid("CA");
    this.outboundCalls.push({
      to: options.to,
      from: options.from,
      url: options.twimlUrl,
      callSid,
    });
    return { callSid };
  }

  public async cancelCall(callSid: string): Promise<void> {
    this.cancelledCalls.push(callSid);
  }

  public async redirectCall(options: RedirectCallOptions): Promise<void> {
    this.redirectedCalls.push({ callSid: options.callSid, twiml: options.twiml });
  }

  public async listConferenceParticipants(
    _options: ListParticipantsOptions,
  ): Promise<readonly ConferenceParticipant[]> {
    return this.conferenceParticipants;
  }

  public async sendSms(options: SendSmsOptions): Promise<SendSmsResult> {
    const messageSid = this.nextSid("SM");
    this.sentSms.push({
      to: options.to,
      from: options.from,
      body: options.body,
      messageSid,
    });
    return { messageSid };
  }

  public async mintVoiceToken(identity: string): Promise<string> {
    return `mock-voice-token:${identity}`;
  }

  public async fetchCall(callSid: string): Promise<CallSnapshot> {
    return {
      callSid,
      status: this.callStatus,
      ...(this.callUpdatedAtMs !== undefined
        ? { updatedAtMs: this.callUpdatedAtMs }
        : {}),
    };
  }
}
