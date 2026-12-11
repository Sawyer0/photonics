import type { CampaignSpec } from '@swarm-voice/contracts';

export type VoiceTransportKind = 'conversation_relay' | 'media_streams';

export interface VoiceTransportSelectionInput {
  readonly mediaStreamsEnabled: boolean;
  readonly spec: CampaignSpec | undefined;
  readonly targetCallId: string | undefined;
}

/**
 * ConversationRelay stays the default. Media Streams is used only when the
 * feature flag is on and the target explicitly opts in via metadata.
 */
export function selectVoiceTransport(
  input: VoiceTransportSelectionInput,
): VoiceTransportKind {
  if (!input.mediaStreamsEnabled || input.spec === undefined || input.targetCallId === undefined) {
    return 'conversation_relay';
  }
  const target = input.spec.targets.find((entry) => entry.id === input.targetCallId);
  return target?.metadata?.['transport'] === 'media_streams'
    ? 'media_streams'
    : 'conversation_relay';
}
