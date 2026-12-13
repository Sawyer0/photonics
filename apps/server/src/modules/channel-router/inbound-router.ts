import { TERMINAL_CAMPAIGN_STATUSES, type SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { DriverRepo } from '../../infra/db/repositories/driver.repo.js';
import type { RoutingRepo } from '../../infra/db/repositories/routing.repo.js';
import type { UserEndpointRepo } from '../../infra/db/repositories/user-endpoint.repo.js';
import type { Logger } from '../../infra/logger.js';
import {
  buildConversationRelayTwiml,
  buildMediaStreamsTwiml,
} from '../../infra/twilio/twiml-builder.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';
import { campaignPinDigest } from '../../infra/security/campaign-pin.js';
import { findCallerVoiceRoutes } from './caller-identity.js';
import {
  resolveDriverIdentity,
  type DriverIdentity,
  type DriverProfile,
} from './driver-identity.js';
import { selectVoiceTransport } from './voice-transport-selection.js';
import type { WebhookIngestor } from './webhook-ingestor.js';

export interface InboundRouterOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly routingRepo: RoutingRepo;
  readonly userEndpointRepo?: UserEndpointRepo;
  readonly driverRepo?: DriverRepo;
  readonly coordinator: SwarmCoordinator;
  readonly webhookIngestor: WebhookIngestor;
  readonly conversationRelayWsUrl: string;
  readonly mediaStreamsEnabled?: boolean;
  readonly mediaStreamsWsUrl?: string;
  readonly nearMissSmsApprovalEnabled: boolean;
  readonly logger: Logger;
  readonly conversationConfigurationId?: string;
}

export interface InboundCallRouteResult {
  readonly routed: boolean;
  readonly twiml: string;
  readonly actorMode?: 'COUNTERPARTY' | 'USER_HITL' | 'INBOUND_TRIAGE';
  readonly campaignId?: string;
  readonly targetCallId?: string;
  readonly blackboard?: SharedBlackboard;
  readonly driver?: DriverProfile;
}

export interface InboundSmsRouteResult {
  readonly duplicate: boolean;
  readonly routed: boolean;
  readonly campaignId?: string;
  readonly targetCallId?: string;
  readonly facts: Record<string, string>;
}

const NEAR_MISS_APPROVAL_PATTERN =
  /^\s*approve\s+([A-Za-z0-9_.-]+)\s+(\d{4})\s*$/iu;

interface NearMissApprovalCommand {
  readonly constraintField: string;
  readonly pin: string;
}

function parseNearMissApproval(body: string): NearMissApprovalCommand | null {
  const match = NEAR_MISS_APPROVAL_PATTERN.exec(body);
  if (match === null) {
    return null;
  }
  const constraintField = match[1];
  const pin = match[2];
  if (constraintField === undefined || pin === undefined) {
    return null;
  }
  return { constraintField, pin };
}

function buildPoliteClosureTwiml(message: string): string {
  return `<Response><Say>${message}</Say><Hangup/></Response>`;
}

export class InboundRouter {
  private readonly db: DbClient;
  private readonly clock: Clock;
  private readonly routingRepo: RoutingRepo;
  private readonly userEndpointRepo: UserEndpointRepo | undefined;
  private readonly driverRepo: DriverRepo | undefined;
  private readonly coordinator: SwarmCoordinator;
  private readonly webhookIngestor: WebhookIngestor;
  private readonly conversationRelayWsUrl: string;
  private readonly mediaStreamsEnabled: boolean;
  private readonly mediaStreamsWsUrl: string;
  private readonly nearMissSmsApprovalEnabled: boolean;
  private readonly logger: Logger;
  private readonly conversationConfigurationId: string | undefined;

  public constructor(options: InboundRouterOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.routingRepo = options.routingRepo;
    this.userEndpointRepo = options.userEndpointRepo;
    this.driverRepo = options.driverRepo;
    this.coordinator = options.coordinator;
    this.webhookIngestor = options.webhookIngestor;
    this.conversationRelayWsUrl = options.conversationRelayWsUrl;
    this.mediaStreamsEnabled = options.mediaStreamsEnabled ?? false;
    this.mediaStreamsWsUrl = options.mediaStreamsWsUrl ?? '';
    this.nearMissSmsApprovalEnabled = options.nearMissSmsApprovalEnabled;
    this.logger = options.logger;
    this.conversationConfigurationId = options.conversationConfigurationId;
  }

  public async routeInboundCall(params: {
    readonly fromNumber: string;
    readonly toNumber: string;
  }): Promise<InboundCallRouteResult> {
    const nowIso = this.clock.now().toISOString();
    const driver = await this.resolveDriverProfile(params.fromNumber);
    const routes = await findCallerVoiceRoutes({
      db: this.db,
      routingRepo: this.routingRepo,
      userEndpointRepo: this.userEndpointRepo,
      fromNumber: params.fromNumber,
      toNumber: params.toNumber,
      nowIso,
    });

    const userRoutes = routes.filter(
      (route) => route.route_role === 'USER_HITL',
    );
    if (userRoutes.length > 0) {
      const distinctTargets = new Set(
        userRoutes.map((route) => route.target_call_id),
      );
      const route = userRoutes[0];
      if (distinctTargets.size > 1 || route === undefined) {
        return this.buildTriageResult(params, driver);
      }
      const blackboard = await this.coordinator.getBlackboard(route.campaign_id);
      if (TERMINAL_CAMPAIGN_STATUSES.includes(blackboard.status)) {
        return this.buildClosureResult(
          route.campaign_id,
          route.target_call_id,
          blackboard,
        );
      }
      return {
        routed: true,
        actorMode: 'USER_HITL',
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        blackboard,
        twiml: buildConversationRelayTwiml({
          wsUrl: this.conversationRelayWsUrl,
          targetCallId: route.target_call_id,
          campaignId: route.campaign_id,
          actorMode: 'USER_HITL',
          callerNumber: params.fromNumber,
          twilioNumber: params.toNumber,
        }),
      };
    }

    const counterpartyRoutes = routes.filter(
      (route) => route.route_role === 'COUNTERPARTY',
    );
    const counterpartyTargets = new Set(
      counterpartyRoutes.map((route) => route.target_call_id),
    );
    const counterparty = counterpartyRoutes[0];
    if (counterparty === undefined || counterpartyTargets.size > 1) {
      return this.buildTriageResult(params, driver);
    }

    const blackboard = await this.coordinator.getBlackboard(
      counterparty.campaign_id,
    );
    if (TERMINAL_CAMPAIGN_STATUSES.includes(blackboard.status)) {
      return this.buildClosureResult(
        counterparty.campaign_id,
        counterparty.target_call_id,
        blackboard,
      );
    }

    const spec = this.mediaStreamsEnabled
      ? await this.coordinator.getCampaignSpec(counterparty.campaign_id)
      : undefined;
    const transport = selectVoiceTransport({
      mediaStreamsEnabled: this.mediaStreamsEnabled,
      spec,
      targetCallId: counterparty.target_call_id,
      actorMode: 'COUNTERPARTY',
    });
    const twiml = transport === 'media_streams'
      ? buildMediaStreamsTwiml({
          wsUrl: this.mediaStreamsWsUrl,
          targetCallId: counterparty.target_call_id,
          campaignId: counterparty.campaign_id,
          actorMode: 'COUNTERPARTY',
          callerNumber: params.fromNumber,
          twilioNumber: params.toNumber,
        })
      : buildConversationRelayTwiml({
          wsUrl: this.conversationRelayWsUrl,
          targetCallId: counterparty.target_call_id,
          campaignId: counterparty.campaign_id,
          actorMode: 'COUNTERPARTY',
          callerNumber: params.fromNumber,
          twilioNumber: params.toNumber,
          ...(this.conversationConfigurationId !== undefined
            ? { conversationConfiguration: this.conversationConfigurationId }
            : {}),
        });

    return {
      routed: true,
      actorMode: 'COUNTERPARTY',
      campaignId: counterparty.campaign_id,
      targetCallId: counterparty.target_call_id,
      blackboard,
      twiml,
    };
  }

  private buildTriageResult(
    params: {
      readonly fromNumber: string;
      readonly toNumber: string;
    },
    driver?: DriverProfile,
  ): InboundCallRouteResult {
    const transport = selectVoiceTransport({
      mediaStreamsEnabled: this.mediaStreamsEnabled,
      actorMode: 'INBOUND_TRIAGE',
      spec: undefined,
      targetCallId: undefined,
    });
    const twiml = transport === 'media_streams'
      ? buildMediaStreamsTwiml({
          wsUrl: this.mediaStreamsWsUrl,
          actorMode: 'INBOUND_TRIAGE',
          callerNumber: params.fromNumber,
          twilioNumber: params.toNumber,
        })
      : buildConversationRelayTwiml({
          wsUrl: this.conversationRelayWsUrl,
          actorMode: 'INBOUND_TRIAGE',
          callerNumber: params.fromNumber,
          twilioNumber: params.toNumber,
        });
    return {
      routed: true,
      actorMode: 'INBOUND_TRIAGE',
      twiml,
      ...(driver !== undefined ? { driver } : {}),
    };
  }

  /** Resolves the caller against the driver roster before the agent speaks. */
  private async resolveDriverProfile(
    fromNumber: string,
  ): Promise<DriverProfile | undefined> {
    const driverRepo = this.driverRepo;
    if (driverRepo === undefined) {
      return undefined;
    }
    const identity: DriverIdentity = await this.db.transaction((tx) =>
      resolveDriverIdentity(tx, driverRepo, fromNumber),
    );
    if (identity.kind === 'KNOWN') {
      this.logger.info(
        { event: 'inbound_driver_resolved', driver_id: identity.profile.id },
        'Inbound caller matched the driver roster',
      );
    } else if (identity.kind === 'AMBIGUOUS') {
      this.logger.warn(
        { event: 'inbound_driver_ambiguous' },
        'Inbound caller matched more than one driver',
      );
    } else {
      this.logger.info(
        { event: 'inbound_driver_unknown', masked_hint: identity.maskedHint },
        'Inbound caller is not a rostered driver',
      );
    }
    return identity.profile;
  }

  private buildClosureResult(
    campaignId: string,
    targetCallId: string,
    blackboard: SharedBlackboard,
  ): InboundCallRouteResult {
    this.logger.info(
      {
        event: 'inbound_call_terminal_closure',
        campaign_id: campaignId,
        target_call_id: targetCallId,
        status: blackboard.status,
      },
      'Delivering polite closure for terminal campaign',
    );
    return {
      routed: false,
      actorMode: 'COUNTERPARTY',
      campaignId,
      targetCallId,
      blackboard,
      twiml: buildPoliteClosureTwiml(
        'Thank you for calling back. Our request has already been completed. Goodbye.',
      ),
    };
  }

  public async routeInboundSms(rawPayload: unknown): Promise<InboundSmsRouteResult> {
    const { claimed, payload } = await this.webhookIngestor.claimSmsWebhook(rawPayload);
    if (!claimed) {
      return { duplicate: true, routed: false, facts: {} };
    }

    const nowIso = this.clock.now().toISOString();
    const route = await this.db.transaction(async (tx) => {
      return this.routingRepo.findActiveRoute(tx, payload.To, payload.From, 'sms', nowIso);
    });

    if (route === null) {
      return { duplicate: false, routed: false, facts: {} };
    }

    const blackboard = await this.coordinator.getBlackboard(route.campaign_id);
    if (TERMINAL_CAMPAIGN_STATUSES.includes(blackboard.status)) {
      return {
        duplicate: false,
        routed: false,
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        facts: {},
      };
    }

    const approval = parseNearMissApproval(payload.Body);
    if (approval !== null) {
      return this.handleNearMissSmsApproval(
        route.campaign_id,
        route.target_call_id,
        approval,
      );
    }
    // Inbound SMS is limited to opt-in near-miss approval: status questions
    // and HITL fact replies are never disclosed or applied over SMS.
    return {
      duplicate: false,
      routed: true,
      campaignId: route.campaign_id,
      targetCallId: route.target_call_id,
      facts: {},
    };
  }

  private async handleNearMissSmsApproval(
    campaignId: string,
    routedTargetCallId: string,
    approval: NearMissApprovalCommand,
  ): Promise<InboundSmsRouteResult> {
    if (!this.nearMissSmsApprovalEnabled) {
      this.logger.info(
        { event: 'near_miss_sms_approval_disabled', campaign_id: campaignId },
        'Ignoring near-miss SMS approval while disabled',
      );
      return {
        duplicate: false,
        routed: false,
        campaignId,
        targetCallId: routedTargetCallId,
        facts: {},
      };
    }
    const digest = campaignPinDigest(campaignId, approval.pin);
    const verified = (
      await this.coordinator.verifyCampaignPin(campaignId, digest)
    ).verified;
    if (!verified) {
      return {
        duplicate: false,
        routed: false,
        campaignId,
        targetCallId: routedTargetCallId,
        facts: {},
      };
    }
    const nearMisses = await this.coordinator.listNearMisses(campaignId);
    const nearMiss = nearMisses.find((entry) =>
      entry.violations.some(
        (violation) => violation.field === approval.constraintField,
      ),
    );
    if (nearMiss === undefined) {
      return {
        duplicate: false,
        routed: false,
        campaignId,
        targetCallId: routedTargetCallId,
        facts: {},
      };
    }
    try {
      await this.coordinator.approveNearMiss(
        campaignId,
        nearMiss.target_call_id,
        approval.constraintField,
      );
    } catch (error: unknown) {
      this.logger.warn(
        {
          event: 'near_miss_sms_approval_rejected',
          campaign_id: campaignId,
          err: error,
        },
        'Near-miss SMS approval did not apply',
      );
      return {
        duplicate: false,
        routed: false,
        campaignId,
        targetCallId: routedTargetCallId,
        facts: {},
      };
    }
    return {
      duplicate: false,
      routed: true,
      campaignId,
      targetCallId: nearMiss.target_call_id,
      facts: {},
    };
  }
}
