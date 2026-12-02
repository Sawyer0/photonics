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
  readonly conferenceName: string;
  readonly callSid: string;
  readonly hold: boolean;
}

export class MockTwilioGateway {
  public readonly outboundCalls: RecordedOutboundCall[] = [];
  public readonly sentSms: RecordedSms[] = [];
  public readonly holdChanges: RecordedHoldChange[] = [];
  private seq = 0;

  public async createOutboundCall(params: {
    readonly to: string;
    readonly from: string;
    readonly url: string;
  }): Promise<{ readonly sid: string }> {
    this.seq += 1;
    const callSid = `CA_MOCK_${String(this.seq).padStart(4, "0")}`;
    this.outboundCalls.push({
      to: params.to,
      from: params.from,
      url: params.url,
      callSid,
    });
    return { sid: callSid };
  }

  public async sendSms(params: {
    readonly to: string;
    readonly from: string;
    readonly body: string;
  }): Promise<{ readonly sid: string }> {
    this.seq += 1;
    const messageSid = `SM_MOCK_${String(this.seq).padStart(4, "0")}`;
    this.sentSms.push({
      to: params.to,
      from: params.from,
      body: params.body,
      messageSid,
    });
    return { sid: messageSid };
  }

  public async setParticipantHold(params: {
    readonly conferenceName: string;
    readonly callSid: string;
    readonly hold: boolean;
  }): Promise<void> {
    this.holdChanges.push(params);
  }
}
