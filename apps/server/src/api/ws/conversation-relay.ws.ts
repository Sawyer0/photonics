import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
  CallCheckpoint, CampaignSpec, SharedBlackboard,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { TwilioSignatureVerifier } from '../../infra/twilio/signature.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import { CallActor } from '../../modules/call-actor/call-actor.js';
import { describeHardConstraint } from '../../modules/call-actor/constraint-description.js';
import { resolveFreightMilestone } from '../../modules/call-actor/freight-milestone-scripts.js';
import { InboundTriageActor } from '../../modules/call-actor/inbound-triage-actor.js';
import type {
  CounterpartyActorFactory,
  InboundTriagePort,
} from '../../modules/call-actor/inbound-triage-port.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import { parseIncomingRelayFrame } from '../../modules/call-actor/relay-protocol.js';
import { ConversationRelayTransport } from '../../modules/call-actor/relay-transport.js';
import { bindRelayVoiceActor } from '../../modules/call-actor/relay-voice-actor.js';
import type { CoordinatorPort } from '../../modules/call-actor/tool-executor.js';
import type { EventBus } from '../../modules/coordinator/event-bus.js';

export const MAX_MALFORMED_FRAMES = 10;

/** Call statuses that must never be rehydrated for a new relay session. */
export const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'DECLINED',
  'FAILED',
  'ABORTED',
]);

export interface RelayWebSocket {
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'close', listener: () => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RelayWebSocketServer {
  on(event: 'connection', listener: (ws: RelayWebSocket, req: IncomingMessage) => void): void;
  emit(event: 'connection', ws: RelayWebSocket, req: IncomingMessage): boolean;
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    callback: (ws: RelayWebSocket) => void,
  ): void;
}

export interface RelayRehydrationSource {
  getCheckpoint(targetCallId: string): Promise<CallCheckpoint | undefined>;
  getCampaignSpec(campaignId: string): Promise<CampaignSpec | undefined>;
  getBlackboard(campaignId: string): Promise<SharedBlackboard>;
}

export interface ConversationRelayWsOptions {
  readonly wss: RelayWebSocketServer;
  readonly publicBaseUrl: string;
  readonly signatureVerifier: TwilioSignatureVerifier;
  readonly actorRegistry: ActorRegistry;
  readonly rehydrationSource: RelayRehydrationSource;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly coordinator: CoordinatorPort;
  readonly disclosureText: string;
  readonly logger: Logger;
  readonly eventBus?: EventBus;
  readonly createInboundTriagePort?: (params: {
    readonly callerNumber: string;
    readonly twilioNumber: string;
    readonly mode: 'INBOUND_TRIAGE' | 'USER_HITL';
  }) => InboundTriagePort;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
}

/**
 * Converts the public HTTP base URL into its `wss://` equivalent. The request
 * path is appended later by the signature verifier, exactly once.
 */
export function buildWssBaseUrl(publicBaseUrl: string): string | undefined {
  const base = publicBaseUrl.endsWith('/') ? publicBaseUrl.slice(0, -1) : publicBaseUrl;
  if (!base.startsWith('https://') && !base.startsWith('wss://')) {
    return undefined;
  }
  const scheme = base.startsWith('wss://') ? 'wss://' : 'https://';
  return `wss://${base.slice(scheme.length)}`;
}

function frameCorrelation(raw: unknown): Record<string, string | undefined> {
  if (typeof raw !== 'object' || raw === null) { return {}; }
  const record: Record<string, unknown> = { ...raw };
  const correlation: Record<string, string | undefined> = {
    session_id: typeof record['sessionId'] === 'string' ? record['sessionId'] : undefined,
  };
  const params = record['customParameters'];
  if (typeof params === 'object' && params !== null) {
    const values: Record<string, unknown> = { ...params };
    correlation['campaign_id'] = typeof values['campaignId'] === 'string'
      ? values['campaignId'] : undefined;
    correlation['target_call_id'] = typeof values['targetCallId'] === 'string'
      ? values['targetCallId'] : undefined;
  }
  return correlation;
}

function handleMalformedFrame(
  options: ConversationRelayWsOptions,
  ws: RelayWebSocket,
  previousCount: number,
  err: unknown,
  correlation: Record<string, string | undefined>,
): number {
  const count = previousCount + 1;
  options.logger.warn(
    { ...correlation, event: 'relay_malformed_frame', malformed_count: count, err },
    'Malformed ConversationRelay frame',
  );
  if (count >= MAX_MALFORMED_FRAMES) {
    options.logger.error(
      { event: 'relay_malformed_limit', malformed_count: count },
      'Closing ConversationRelay socket after consecutive malformed frames',
    );
    ws.close(1007, 'Too many consecutive malformed messages');
    return 0;
  }
  return count;
}

async function rehydrateCallActor(
  options: ConversationRelayWsOptions,
  ws: RelayWebSocket,
  targetCallId: string,
  sessionId: string,
): Promise<RelayActor | undefined> {
  const checkpoint = await options.rehydrationSource.getCheckpoint(targetCallId);
  if (checkpoint === undefined) { return undefined; }
  if (TERMINAL_CALL_STATUSES.has(checkpoint.status)) { return undefined; }
  const spec = await options.rehydrationSource.getCampaignSpec(checkpoint.campaign_id);
  if (spec === undefined) { return undefined; }
  const blackboard = await options.rehydrationSource.getBlackboard(checkpoint.campaign_id);
  const milestone = spec.plugin_id === 'freight-swarm'
    ? resolveFreightMilestone(spec, checkpoint.target_id)
    : undefined;
  const transport = new ConversationRelayTransport({
    sendFrame: (serializedFrame) => { ws.send(serializedFrame); },
    logger: options.logger,
    correlation: () => ({
      campaign_id: checkpoint.campaign_id,
      target_call_id: targetCallId,
    }),
  });
  const actor = new CallActor({
    campaignId: checkpoint.campaign_id,
    targetCallId,
    targetName: checkpoint.target_name,
    goal: spec.goal,
    hardConstraints: spec.hard_constraints.map(describeHardConstraint),
    disclosureText: options.disclosureText,
    sttHints: spec.stt_hints ?? [],
    initialBlackboard: blackboard,
    clock: options.clock,
    llm: options.llm,
    logger: options.logger,
    coordinator: options.coordinator,
    session: transport,
    ...(options.eventBus !== undefined ? { eventBus: options.eventBus } : {}),
    ...(spec.twilio_from_number !== undefined
      ? { callerIdE164: spec.twilio_from_number }
      : {}),
    ...(spec.fan_in_mode === 'COLLECT_AND_RANK'
      ? { collectContactDetails: true }
      : {}),
    enableFreightExceptionGate: spec.plugin_id === 'freight-swarm',
    ...(milestone !== undefined ? { milestone } : {}),
  });
  if (checkpoint.resume_anchor !== null) {
    actor.seedResumeSummary(checkpoint.resume_anchor.summary);
  }
  const relayActor = bindRelayVoiceActor(transport, actor);
  options.actorRegistry.register(targetCallId, relayActor);
  options.actorRegistry.bindSession(targetCallId, sessionId);
  return relayActor;
}

export function attachConversationRelayWs(options: ConversationRelayWsOptions): {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
} {
  options.wss.on('connection', (ws: RelayWebSocket) => {
    let boundActor: RelayActor | undefined;
    let sessionId: string | undefined;
    let boundTargetCallId: string | undefined;
    let malformedCount = 0;
    let socketClosed = false;

    ws.on('close', () => {
      socketClosed = true;
      if (boundTargetCallId !== undefined) {
        options.actorRegistry.remove(boundTargetCallId);
      }
      if (sessionId !== undefined) {
        options.actorRegistry.removeSession(sessionId);
      }
      boundActor?.close();
    });

    ws.on('message', (rawBuffer: Buffer) => {
      void (async () => {
        if (socketClosed) { return; }
        let raw: unknown;
        try {
          raw = JSON.parse(rawBuffer.toString('utf8'));
        } catch (err: unknown) {
          const correlation = sessionId === undefined ? {} : { session_id: sessionId };
          malformedCount = handleMalformedFrame(
            options, ws, malformedCount, err, correlation,
          );
          socketClosed = malformedCount === 0;
          return;
        }
        try {
          const frame = parseIncomingRelayFrame(raw);
          malformedCount = 0;
          if (frame.type === 'setup') {
            sessionId = frame.sessionId;
            const targetCallId = frame.customParameters?.['targetCallId'];
            const actorMode = frame.customParameters?.['actorMode'];
            const callerNumber = frame.customParameters?.['callerNumber'];
            const twilioNumber = frame.customParameters?.['twilioNumber'];
            boundActor =
              (targetCallId !== undefined
                ? options.actorRegistry.getByCallId(targetCallId)
                : undefined) ?? options.actorRegistry.getBySessionId(frame.sessionId);
            if (
              boundActor === undefined &&
              (actorMode === 'INBOUND_TRIAGE' || actorMode === 'USER_HITL') &&
              callerNumber !== undefined &&
              twilioNumber !== undefined &&
              options.createInboundTriagePort !== undefined
            ) {
              const mode = actorMode;
              const transport = new ConversationRelayTransport({
                sendFrame: (serializedFrame) => { ws.send(serializedFrame); },
                logger: options.logger,
                correlation: () => ({
                  session_id: frame.sessionId,
                  target_call_id: targetCallId,
                }),
              });
              const triage = new InboundTriageActor({
                mode,
                callerNumber,
                twilioNumber,
                clock: options.clock,
                llm: options.llm,
                logger: options.logger,
                port: options.createInboundTriagePort({
                  callerNumber,
                  twilioNumber,
                  mode,
                }),
                session: transport,
                ...(options.createCounterpartyActor !== undefined
                  ? { createCounterpartyActor: options.createCounterpartyActor }
                  : {}),
              });
              boundActor = bindRelayVoiceActor(transport, triage);
              options.actorRegistry.registerSession(frame.sessionId, boundActor);
            }
            if (boundActor === undefined && targetCallId !== undefined &&
                (frame.connectionType === 'reconnect' ||
                 frame.connectionType === 'initial')) {
              boundActor = await rehydrateCallActor(
                options, ws, targetCallId, frame.sessionId,
              );
            }
            if (boundActor === undefined) {
              options.logger.warn(
                {
                  ...frameCorrelation(raw),
                  event: 'relay_actor_not_found',
                  session_id: frame.sessionId,
                  target_call_id: targetCallId,
                },
                'No CallActor registered for ConversationRelay setup',
              );
              socketClosed = true;
              ws.close(1008, 'Unknown call actor');
              return;
            }
            if (targetCallId !== undefined) {
              boundTargetCallId = targetCallId;
              options.actorRegistry.bindSession(targetCallId, frame.sessionId);
            }
          }
          if (boundActor === undefined) {
            ws.close(1008, 'Setup required');
            return;
          }
          await boundActor.handleFrame(frame);
        } catch (err: unknown) {
          malformedCount = handleMalformedFrame(
            options, ws, malformedCount, err, frameCorrelation(raw),
          );
          socketClosed = malformedCount === 0;
        }
      })();
    });
  });

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
      const signatureHeader = req.headers['x-twilio-signature'];
      const signature =
        typeof signatureHeader === 'string'
          ? signatureHeader
          : Array.isArray(signatureHeader)
            ? signatureHeader[0]
            : undefined;
      const requestUrl = req.url ?? '/';
      const signedBaseUrl = buildWssBaseUrl(options.publicBaseUrl);
      const valid = signedBaseUrl !== undefined && options.signatureVerifier.verify({
        publicBaseUrl: signedBaseUrl,
        requestUrl,
        params: {},
        signature,
      });

      if (!valid) {
        options.logger.warn(
          { event: 'relay_ws_unauthorized', url: requestUrl },
          'Rejected ConversationRelay WebSocket upgrade due to invalid Twilio signature',
        );
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      options.wss.handleUpgrade(req, socket, head, (ws) => {
        options.wss.emit('connection', ws, req);
      });
    },
  };
}
