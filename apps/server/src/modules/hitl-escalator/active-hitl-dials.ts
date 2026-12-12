export interface WaitingBusinessLeg {
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
}

export interface AttachedEscalation {
  readonly escalationId: string;
  readonly targetCallId: string;
  readonly missingFactKeys: readonly string[];
  readonly questionForUser: string;
}

export interface ActiveCampaignDial {
  readonly campaignId: string;
  readonly userEndpoint: string;
  readonly userCallSid: string;
  readonly ringStartedAtMs: number;
  readonly expiresAtMs: number;
  readonly attachedEscalations: AttachedEscalation[];
  readonly waitingLegs: WaitingBusinessLeg[];
}

export interface ActiveDialAttachment {
  readonly escalationId: string;
  readonly targetCallId: string;
  readonly conferenceSid: string;
  readonly businessCallSid: string;
  readonly missingFactKeys: readonly string[];
  readonly questionForUser: string;
}

export class ActiveHitlDials {
  private readonly campaigns = new Map<string, ActiveCampaignDial>();
  private readonly campaignLocks = new Map<string, Promise<void>>();

  public async withCampaignLock<T>(
    campaignId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const previous = this.campaignLocks.get(campaignId) ?? Promise.resolve();
    const result = previous.then(action, action);
    const settled = result.then(
      (): void => undefined,
      (): void => undefined,
    );
    this.campaignLocks.set(campaignId, settled);
    try {
      return await result;
    } finally {
      if (this.campaignLocks.get(campaignId) === settled) {
        this.campaignLocks.delete(campaignId);
      }
    }
  }

  public get(campaignId: string): ActiveCampaignDial | undefined {
    return this.campaigns.get(campaignId);
  }

  public set(campaignId: string, activeDial: ActiveCampaignDial): void {
    this.campaigns.set(campaignId, activeDial);
  }

  public delete(campaignId: string): void {
    this.campaigns.delete(campaignId);
  }

  public attach(
    activeDial: ActiveCampaignDial,
    attachment: ActiveDialAttachment,
    escalationCreated: boolean,
  ): void {
    activeDial.waitingLegs.push({
      targetCallId: attachment.targetCallId,
      conferenceSid: attachment.conferenceSid,
      businessCallSid: attachment.businessCallSid,
    });
    if (
      escalationCreated
      || !activeDial.attachedEscalations.some(
        (item) => item.escalationId === attachment.escalationId,
      )
    ) {
      activeDial.attachedEscalations.push({
        escalationId: attachment.escalationId,
        targetCallId: attachment.targetCallId,
        missingFactKeys: attachment.missingFactKeys,
        questionForUser: attachment.questionForUser,
      });
    }
  }

  public getQueuedQuestions(campaignId: string): readonly string[] {
    const activeDial = this.get(campaignId);
    return activeDial?.attachedEscalations.map((item) => item.questionForUser) ?? [];
  }
}
