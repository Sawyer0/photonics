export type RelayActorMode = "COUNTERPARTY" | "USER_HITL" | "INBOUND_TRIAGE";

export interface ConversationRelayTwimlOptions {
  readonly wsUrl: string;
  readonly targetCallId?: string;
  readonly campaignId?: string;
  readonly actorMode?: RelayActorMode;
  readonly callerNumber?: string;
  readonly twilioNumber?: string;
  readonly eotThreshold?: string;
  readonly turnMinSilence?: string;
  readonly speechTimeout?: string;
  readonly interruptSensitivity?: 'low' | 'medium' | 'high';
  readonly ignoreBackchannel?: boolean;
  readonly echoPromptFiltering?: boolean;
  /** Conversation Orchestrator configuration ID (TAC). */
  readonly conversationConfiguration?: string;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildBusinessConferenceTwiml(
  conferenceName: string,
  waitUrl = '',
): string {
  const escapedName = escapeXml(conferenceName);
  const escapedWaitUrl = escapeXml(waitUrl);
  return (
    '<Response><Dial>' +
    `<Conference beep="false" waitUrl="${escapedWaitUrl}" ` +
    `endConferenceOnExit="true">${escapedName}</Conference>` +
    '</Dial></Response>'
  );
}

function buildParameter(name: string, value: string | undefined): string {
  return value === undefined
    ? ''
    : `<Parameter name="${escapeXml(name)}" value="${escapeXml(value)}" />`;
}

export function buildConversationRelayTwiml(options: ConversationRelayTwimlOptions): string {
  const escapedUrl = escapeXml(options.wsUrl);
  const parameters =
    buildParameter('targetCallId', options.targetCallId) +
    buildParameter('campaignId', options.campaignId) +
    buildParameter('actorMode', options.actorMode) +
    buildParameter('callerNumber', options.callerNumber) +
    buildParameter('twilioNumber', options.twilioNumber);
  const attributes = [
    `url="${escapedUrl}"`,
    'turnDetection="true"',
    `eotThreshold="${escapeXml(options.eotThreshold ?? '0.8')}"`,
    `turnMinSilence="${escapeXml(options.turnMinSilence ?? '300')}"`,
    `speechTimeout="${escapeXml(options.speechTimeout ?? '2000')}"`,
    `ignoreBackchannel="${String(options.ignoreBackchannel ?? true)}"`,
    `echoPromptFiltering="${String(options.echoPromptFiltering ?? true)}"`,
    `interruptSensitivity="${options.interruptSensitivity ?? 'medium'}"`,
    'deepgramSmartFormat="true"',
    'applicationReconnect="true"',
    'events="speaker-events tokens-played config-updated"',
    ...(options.conversationConfiguration !== undefined
      ? [
          `conversationConfiguration="${escapeXml(options.conversationConfiguration)}"`,
        ]
      : []),
  ].join(' ');

  return (
    '<Response><Connect>' +
    `<ConversationRelay ${attributes}>` +
    parameters +
    '</ConversationRelay>' +
    '</Connect></Response>'
  );
}

export interface MediaStreamsTwimlOptions {
  readonly wsUrl: string;
  readonly targetCallId?: string;
  readonly campaignId?: string;
  readonly actorMode?: RelayActorMode;
  readonly callerNumber?: string;
  readonly twilioNumber?: string;
}

export function buildMediaStreamsTwiml(options: MediaStreamsTwimlOptions): string {
  const escapedUrl = escapeXml(options.wsUrl);
  const parameters =
    buildParameter('targetCallId', options.targetCallId) +
    buildParameter('campaignId', options.campaignId) +
    buildParameter('actorMode', options.actorMode) +
    buildParameter('callerNumber', options.callerNumber) +
    buildParameter('twilioNumber', options.twilioNumber);
  return (
    '<Response><Start>' +
    `<Stream url="${escapedUrl}" track="inbound_track">` +
    parameters +
    '</Stream></Start>' +
    '<Pause length="3600"/></Response>'
  );
}

export function buildDeskJoinConferenceTwiml(conferenceName: string): string {
  const escapedName = escapeXml(conferenceName);
  return (
    '<Response><Dial>' +
    `<Conference beep="false" endConferenceOnExit="true">${escapedName}</Conference>` +
    '</Dial></Response>'
  );
}

export function buildSayTwiml(text: string): string {
  return `<Response><Say>${escapeXml(text)}</Say></Response>`;
}
