import {
  LoadStatusSchema,
  type CampaignSpec,
  type LoadStatus,
  type SharedBlackboard,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { IdempotencyRepo } from '../../infra/db/repositories/idempotency.repo.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioGateway } from '../../infra/twilio/twilio-gateway.js';

const FREIGHT_PLUGIN_ID = 'freight-swarm';

export interface ShipperSmsInput {
  readonly loadId: string;
  readonly loadStatus: LoadStatus | null;
  readonly milestone?: string;
  readonly currentCity?: string;
  readonly etaIso?: string;
}

/**
 * Builds the shipper SMS from the final projected load status. A RED or
 * unknown status always gets the neutral holding line: an ETA is never
 * invented.
 */
export function buildShipperSms(input: ShipperSmsInput): string {
  const eta = input.etaIso;
  if (input.loadStatus === 'GREEN' && eta !== undefined) {
    const where = input.currentCity !== undefined ? ` near ${input.currentCity}` : '';
    const milestone = input.milestone !== undefined ? ` (${input.milestone})` : '';
    return `Load ${input.loadId} update${milestone}: driver is on schedule${where}. ETA ${eta}.`;
  }
  if (input.loadStatus === 'YELLOW' && eta !== undefined) {
    return `Load ${input.loadId} update: driver is delayed. Revised ETA ${eta}.`;
  }
  return `Update pending from dispatch on Load ${input.loadId}.`;
}

export interface ShipperNotifierDeps {
  readonly db: DbClient;
  readonly idempotencyRepo: IdempotencyRepo;
  readonly twilioGateway: TwilioGateway;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly fromNumber?: string;
  readonly onSmsSent?: (info: {
    readonly campaignId: string;
    readonly note: string;
  }) => Promise<void>;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveShipperPhone(spec: CampaignSpec): string | undefined {
  for (const target of spec.targets) {
    const phone = readString(target.metadata?.['shipper_phone']);
    if (phone !== undefined) {
      return phone;
    }
  }
  return readString(spec.verified_user_facts?.['shipper_phone']);
}

function resolveLoadId(spec: CampaignSpec): string {
  for (const target of spec.targets) {
    const loadId = readString(target.metadata?.['load_id']);
    if (loadId !== undefined) {
      return loadId;
    }
  }
  return spec.campaign_id;
}

/**
 * Sends exactly one shipper SMS per freight campaign at terminal completion.
 * The idempotency claim is the durable once-per-campaign guard.
 */
export class ShipperNotifier {
  private readonly deps: ShipperNotifierDeps;

  public constructor(deps: ShipperNotifierDeps) {
    this.deps = deps;
  }

  public async notifyOnCampaignCompleted(
    spec: CampaignSpec,
    blackboard: SharedBlackboard,
  ): Promise<void> {
    if (spec.plugin_id !== FREIGHT_PLUGIN_ID) {
      return;
    }
    const shipperPhone = resolveShipperPhone(spec);
    const from = spec.twilio_from_number ?? this.deps.fromNumber;
    if (shipperPhone === undefined || from === undefined) {
      this.deps.logger.warn(
        {
          event: 'shipper_sms_skipped',
          campaign_id: spec.campaign_id,
          has_shipper_phone: shipperPhone !== undefined,
          has_from_number: from !== undefined,
        },
        'Shipper SMS skipped: missing shipper phone or sender number',
      );
      return;
    }

    const nowIso = this.deps.clock.now().toISOString();
    const claimed = await this.deps.db.transaction((tx) =>
      this.deps.idempotencyRepo.tryClaim(
        tx,
        `shipper-sms:${spec.campaign_id}`,
        'freight_shipper_sms',
        nowIso,
      ),
    );
    if (!claimed) {
      return;
    }

    const facts: Record<string, unknown> = {
      ...blackboard.verified_user_facts,
      ...(blackboard.best_candidate?.facts ?? {}),
    };
    const parsedStatus = LoadStatusSchema.safeParse(facts['load_status']);
    const milestone = readString(facts['milestone']);
    const currentCity = readString(facts['current_city']);
    const etaIso = readString(facts['eta_iso']);
    const body = buildShipperSms({
      loadId: resolveLoadId(spec),
      loadStatus: parsedStatus.success ? parsedStatus.data : null,
      ...(milestone !== undefined ? { milestone } : {}),
      ...(currentCity !== undefined ? { currentCity } : {}),
      ...(etaIso !== undefined ? { etaIso } : {}),
    });

    try {
      await this.deps.twilioGateway.sendSms({ to: shipperPhone, from, body });
      await this.deps.onSmsSent?.({
        campaignId: spec.campaign_id,
        note: `Shipper notified via SMS: ${body}`,
      });
    } catch (error: unknown) {
      this.deps.logger.error(
        { event: 'shipper_sms_failed', campaign_id: spec.campaign_id, err: error },
        'Shipper SMS dispatch failed',
      );
    }
  }
}
