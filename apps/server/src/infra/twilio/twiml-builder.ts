export type RelayActorMode = "COUNTERPARTY" | "USER_HITL" | "INBOUND_TRIAGE";

export interface ConversationRelayTwimlOptions {
  readonly wsUrl: string;
  readonly targetCallId?: string;
  readonly campaignId?: string;
  readonly actorMode?: RelayActorMode;
  readonly callerNumber?: string;
  readonly twilioNumber?: string;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildBusinessConferenceTwiml(conferenceName: string): string {
  const escapedName = escapeXml(conferenceName);
  return (
    '<Response><Dial>' +
    `<Conference beep="false" waitUrl="" endConferenceOnExit="true">${escapedName}</Conference>` +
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

  return (
    '<Response><Connect>' +
    `<ConversationRelay url="${escapedUrl}" ` +
    'turnDetection="true" ' +
    'eotThreshold="0.8" ' +
    'turnMinSilence="300" ' +
    'speechTimeout="2000" ' +
    'ignoreBackchannel="true" ' +
    'echoPromptFiltering="true" ' +
    'interruptSensitivity="medium" ' +
    'deepgramSmartFormat="true" ' +
    'applicationReconnect="true" ' +
    'events="speaker-events tokens-played config-updated">' +
    parameters +
    '</ConversationRelay>' +
    '</Connect></Response>'
  );
}
