import type { SharedBlackboard } from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import type { RoutingRepo } from '../../infra/db/repositories/routing.repo.js';
import type { Logger } from '../../infra/logger.js';
import { buildConversationRelayTwiml } from '../../infra/twilio/twiml-builder.js';
import type { SwarmCoordinator } from '../coordinator/swarm-coordinator.js';
import type { SmsFactParser } from './sms-fact-parser.js';
import type { WebhookIngestor } from './webhook-ingestor.js';

export interface InboundRouterOptions {
  readonly db: DbClient;
  readonly clock: Clock;
  readonly routingRepo: RoutingRepo;
  readonly coordinator: SwarmCoordinator;
  readonly webhookIngestor: WebhookIngestor;
  readonly smsFactParser: SmsFactParser;
  readonly conversationRelayWsUrl: string;
  readonly logger: Logger;
}

export interface InboundCallRouteResult {
  readonly routed: boolean;
  readonly twiml: string;
  readonly campaignId?: string;
  readonly targetCallId?: string;
  readonly blackboard?: SharedBlackboard;
}

export interface InboundSmsRouteResult {
  readonly duplicate: boolean;
  readonly routed: boolean;
  readonly campaignId?: string;
  readonly targetCallId?: string;
  readonly facts: Record<string, string>;
}

const TERMINAL_STATUSES = new Set(['BOOKED', 'EXPIRED', 'CANCELLED', 'FAILED']);

function buildPoliteClosureTwiml(message: string): string {
  return `<Response><Say>${message}</Say><Hangup/></Response>`;
}

export class InboundRouter {
  private readonly db: DbClient;
  private readonly clock: Clock;
  private readonly routingRepo: RoutingRepo;
  private readonly coordinator: SwarmCoordinator;
  private readonly webhookIngestor: WebhookIngestor;
  private readonly smsFactParser: SmsFactParser;
  private readonly conversationRelayWsUrl: string;
  private readonly logger: Logger;

  public constructor(options: InboundRouterOptions) {
    this.db = options.db;
    this.clock = options.clock;
    this.routingRepo = options.routingRepo;
    this.coordinator = options.coordinator;
    this.webhookIngestor = options.webhookIngestor;
    this.smsFactParser = options.smsFactParser;
    this.conversationRelayWsUrl = options.conversationRelayWsUrl;
    this.logger = options.logger;
  }

  public async routeInboundCall(params: {
    readonly fromNumber: string;
    readonly toNumber: string;
  }): Promise<InboundCallRouteResult> {
    const nowIso = this.clock.now().toISOString();
    const route = await this.db.transaction(async (tx) => {
      return this.routingRepo.findActiveRoute(
        tx,
        params.toNumber,
        params.fromNumber,
        'voice',
        nowIso,
      );
    });

    if (route === null) {
      return {
        routed: false,
        twiml: buildPoliteClosureTwiml(
          'Thank you for calling. This request is no longer active. Goodbye.',
        ),
      };
    }

    const blackboard = await this.coordinator.getBlackboard(route.campaign_id);
    if (TERMINAL_STATUSES.has(blackboard.status)) {
      this.logger.info(
        {
          event: 'inbound_call_terminal_closure',
          campaign_id: route.campaign_id,
          target_call_id: route.target_call_id,
          status: blackboard.status,
        },
        'Delivering polite closure for terminal campaign',
      );
      return {
        routed: false,
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        blackboard,
        twiml: buildPoliteClosureTwiml(
          'Thank you for calling back. Our request has already been completed. Goodbye.',
        ),
      };
    }

    const twiml = buildConversationRelayTwiml({
      wsUrl: this.conversationRelayWsUrl,
      targetCallId: route.target_call_id,
      campaignId: route.campaign_id,
    });

    return {
      routed: true,
      campaignId: route.campaign_id,
      targetCallId: route.target_call_id,
      blackboard,
      twiml,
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
    if (TERMINAL_STATUSES.has(blackboard.status)) {
      return {
        duplicate: false,
        routed: false,
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        facts: {},
      };
    }

    const facts = await this.smsFactParser.parseReply(payload.Body, []);
    if (Object.keys(facts).length > 0) {
      await this.coordinator.reportFact({
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        facts,
      });
      await this.coordinator.applyVerifiedUserFacts(route.campaign_id, facts);
      await this.coordinator.scheduleCallback({
        campaignId: route.campaign_id,
        targetCallId: route.target_call_id,
        fireAtIso: nowIso,
        resumeAnchor: {
          turn_index: 0,
          summary: 'User replied via SMS',
          captured_at: nowIso,
        },
        reason: 'USER_SMS_REPLY',
      });
    }

    return {
      duplicate: false,
      routed: true,
      campaignId: route.campaign_id,
      targetCallId: route.target_call_id,
      facts,
    };
  }
}
