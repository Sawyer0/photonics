export interface ConversationRelayTwimlOptions {
  readonly wsUrl: string;
  readonly targetCallId: string;
  readonly campaignId: string;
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

export function buildConversationRelayTwiml(options: ConversationRelayTwimlOptions): string {
  const escapedUrl = escapeXml(options.wsUrl);
  const escapedTargetCallId = escapeXml(options.targetCallId);
  const escapedCampaignId = escapeXml(options.campaignId);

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
    `<Parameter name="targetCallId" value="${escapedTargetCallId}" />` +
    `<Parameter name="campaignId" value="${escapedCampaignId}" />` +
    '</ConversationRelay>' +
    '</Connect></Response>'
  );
}
