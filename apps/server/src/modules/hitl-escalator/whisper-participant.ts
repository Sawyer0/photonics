import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

/** Removes the `app:` AI participant from a conference after a whisper accept. */
export async function disconnectAiParticipant(
  deps: { readonly twilio: TwilioGateway; readonly logger: Logger },
  conferenceSid: string,
): Promise<void> {
  try {
    const participants = await deps.twilio.listConferenceParticipants({
      conferenceSid,
    });
    for (const participant of participants) {
      if (participant.to?.startsWith('app:') === true) {
        await deps.twilio.disconnectParticipant({
          conferenceSid,
          callSid: participant.callSid,
        });
      }
    }
  } catch (error: unknown) {
    deps.logger.warn(
      {
        event: 'ai_participant_disconnect_failed',
        conference_sid: conferenceSid,
        err: error,
      },
      'Failed to disconnect the AI participant after whisper accept',
    );
  }
}
