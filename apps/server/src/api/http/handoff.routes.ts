import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { DispatcherHandoff } from '../../modules/hitl-escalator/dispatcher-handoff.js';
import type { DispatcherOutcome } from '../../modules/hitl-escalator/handoff-events.js';
import { verifyTwilioSignatureOrThrow } from './twilio-signature-guard.js';

export interface HandoffRoutesOptions {
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly dispatcherHandoff?: DispatcherHandoff;
}

const HandoffOutcomeBodySchema = z.object({
  HandoffId: z.string().min(1).optional(),
  handoff_id: z.string().min(1).optional(),
  CampaignId: z.string().min(1).optional(),
  campaign_id: z.string().min(1).optional(),
  TargetCallId: z.string().min(1).optional(),
  target_call_id: z.string().min(1).optional(),
  DialCallStatus: z.string().min(1).optional(),
  CallStatus: z.string().min(1).optional(),
});

const DISPATCHER_OUTCOME_BY_STATUS: Readonly<Record<string, DispatcherOutcome>> = {
  answered: 'ANSWERED',
  completed: 'ANSWERED',
  'in-progress': 'ANSWERED',
  'no-answer': 'TIMED_OUT',
  busy: 'TIMED_OUT',
  canceled: 'CANCELLED',
  failed: 'FAILED',
};

/** Dispatcher leg status callback from the receiving Studio Flow. */
export function registerHandoffRoutes(
  app: FastifyInstance,
  options: HandoffRoutesOptions,
): void {
  app.post('/v1/webhooks/twilio/handoff', async (request, reply) => {
    const params = verifyTwilioSignatureOrThrow(
      request,
      options.publicBaseUrl,
      options.signatureVerifier,
    );
    const body = HandoffOutcomeBodySchema.parse(params);
    const handoffId = body.HandoffId ?? body.handoff_id;
    const campaignId = body.CampaignId ?? body.campaign_id;
    const targetCallId = body.TargetCallId ?? body.target_call_id;
    if (
      handoffId === undefined
      || campaignId === undefined
      || targetCallId === undefined
    ) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'handoff_id, campaign_id, and target_call_id are required',
        },
      });
    }
    const status = (body.DialCallStatus ?? body.CallStatus ?? '').toLowerCase();
    const dispatcherOutcome = DISPATCHER_OUTCOME_BY_STATUS[status] ?? 'FAILED';
    const recorded = options.dispatcherHandoff !== undefined
      ? await options.dispatcherHandoff.recordOutcome({
          handoffId,
          campaignId,
          targetCallId,
          dispatcherOutcome,
        })
      : false;
    return reply.status(200).send({ recorded });
  });
}
