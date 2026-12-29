import { CampaignSpecSchema, type CampaignSpec } from '@swarm-voice/contracts';
import type { DbClient } from '../../infra/db/client.js';
import type { CampaignRepo } from '../../infra/db/repositories/campaign.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';
import type { ActorRegistry } from '../call-actor/actor-registry.js';

export interface FreightVoicemailContext {
  readonly campaignId: string;
  readonly targetCallId: string;
}

export interface FreightVoicemailCoordinator {
  updateCallCheckpointStatus(
    campaignId: string,
    targetCallId: string,
    status: 'COMPLETED',
    twilioCallSid: string,
  ): Promise<void>;
}

export interface FreightVoicemailDeps {
  readonly db: DbClient;
  readonly logger: Logger;
  readonly coordinator: FreightVoicemailCoordinator;
  readonly actorRegistry?: ActorRegistry;
  readonly twilioGateway?: TwilioGateway;
  readonly campaignRepo?: CampaignRepo;
  readonly fromNumber?: string;
  readonly onSmsSent?: (info: {
    readonly campaignId: string;
    readonly targetCallId: string;
    readonly note: string;
  }) => Promise<void>;
}

async function loadFreightSpec(
  deps: FreightVoicemailDeps,
  campaignId: string,
): Promise<CampaignSpec | undefined> {
  const repo = deps.campaignRepo;
  if (repo === undefined) {
    return undefined;
  }
  const row = await deps.db.transaction((tx) => repo.findById(tx, campaignId));
  if (row === null) {
    return undefined;
  }
  const parsed = CampaignSpecSchema.safeParse(JSON.parse(row.spec_json));
  return parsed.success && parsed.data.plugin_id === 'freight-swarm'
    ? parsed.data
    : undefined;
}

/**
 * On a freight voicemail: abort the AI stream, hang up the machine leg as a
 * clean completion, and text the driver so the check-call is not lost.
 * Returns false when the campaign is not freight-swarm so the caller can keep
 * its existing retry behavior.
 */
export async function handleFreightMachineStart(
  deps: FreightVoicemailDeps,
  context: FreightVoicemailContext,
  callSid: string,
): Promise<boolean> {
  const spec = await loadFreightSpec(deps, context.campaignId);
  if (spec === undefined) {
    return false;
  }
  deps.actorRegistry?.getByCallId(context.targetCallId)?.onMachineDetected?.();
  const gateway = deps.twilioGateway;
  if (gateway === undefined) {
    return true;
  }
  try {
    // Redirect to a clean hangup so the call ends as `completed` rather
    // than `canceled` (which would drive an automatic retry).
    await gateway.redirectCall({
      callSid,
      twiml: '<Response><Hangup/></Response>',
    });
  } catch (err: unknown) {
    deps.logger.warn(
      { event: 'freight_machine_hangup_failed', err, campaign_id: context.campaignId },
      'Failed to hang up the machine leg',
    );
    await gateway.cancelCall(callSid).catch(() => undefined);
  }
  try {
    await deps.coordinator.updateCallCheckpointStatus(
      context.campaignId,
      context.targetCallId,
      'COMPLETED',
      callSid,
    );
  } catch (err: unknown) {
    deps.logger.warn(
      {
        event: 'freight_voicemail_checkpoint_failed',
        err,
        campaign_id: context.campaignId,
      },
      'Failed to close the checkpoint after a voicemail hangup',
    );
  }
  const target =
    spec.targets.find(
      (item) => `${context.campaignId}:${item.id}` === context.targetCallId,
    ) ?? spec.targets[0];
  const from = deps.fromNumber ?? spec.twilio_from_number;
  if (target !== undefined && from !== undefined) {
    const loadId = target.metadata?.['load_id'];
    const loadLabel = typeof loadId === 'string' ? ` for Load ${loadId}` : '';
    try {
      await gateway.sendSms({
        to: target.phone,
        from,
        body:
          `Freight check-call${loadLabel} reached voicemail. ` +
          'Reply with your milestone, current city, ETA, and any issue, ' +
          'or call us back.',
      });
      await deps.onSmsSent?.({
        campaignId: context.campaignId,
        targetCallId: context.targetCallId,
        note: `No answer — sent voicemail follow-up SMS${loadLabel}.`,
      });
    } catch (err: unknown) {
      deps.logger.error(
        { event: 'freight_driver_sms_failed', err, campaign_id: context.campaignId },
        'Failed to send driver SMS fallback',
      );
    }
  }
  return true;
}
