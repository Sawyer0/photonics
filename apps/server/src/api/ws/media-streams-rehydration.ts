import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import { CallActor } from '../../modules/call-actor/call-actor.js';
import { describeHardConstraint } from '../../modules/call-actor/constraint-description.js';
import { resolveFreightMilestone } from '../../modules/call-actor/freight-milestone-scripts.js';
import { bindMediaStreamsVoiceActor } from '../../modules/call-actor/media-streams-voice-actor.js';
import type { RelayActor } from '../../modules/call-actor/relay-actor.js';
import type { CoordinatorPort } from '../../modules/call-actor/tool-executor.js';
import type { EventBus } from '../../modules/coordinator/event-bus.js';
import type { ActorRegistry } from '../../modules/call-actor/actor-registry.js';
import {
  TERMINAL_CALL_STATUSES,
  type RelayRehydrationSource,
} from './conversation-relay.ws.js';
import {
  createMediaTransport,
  type MediaStreamSocket,
  type MediaTransportFactoryDeps,
} from './media-streams-session-factory.js';

export interface MediaStreamsRehydrationDeps extends MediaTransportFactoryDeps {
  readonly rehydrationSource: RelayRehydrationSource;
  readonly actorRegistry: ActorRegistry;
  readonly llm: LlmGateway;
  readonly coordinator: CoordinatorPort;
  readonly disclosureText: string;
  readonly eventBus?: EventBus;
}

/**
 * Rebuilds a counterparty `CallActor` from its checkpoint for a Media Streams
 * reconnect, registering the socket-facing actor by call and stream id.
 */
export async function rehydrateMediaCallActor(
  deps: MediaStreamsRehydrationDeps,
  ws: MediaStreamSocket,
  targetCallId: string,
  streamSid: string,
): Promise<RelayActor | undefined> {
  const checkpoint = await deps.rehydrationSource.getCheckpoint(targetCallId);
  if (checkpoint === undefined || TERMINAL_CALL_STATUSES.has(checkpoint.status)) {
    return undefined;
  }
  const spec = await deps.rehydrationSource.getCampaignSpec(checkpoint.campaign_id);
  if (spec === undefined) {
    return undefined;
  }
  const blackboard = await deps.rehydrationSource.getBlackboard(checkpoint.campaign_id);
  const milestone = spec.plugin_id === 'freight-swarm'
    ? resolveFreightMilestone(spec, checkpoint.target_id)
    : undefined;
  const transport = createMediaTransport(deps, ws, streamSid, () => ({
    campaign_id: checkpoint.campaign_id,
    target_call_id: targetCallId,
  }));
  await transport.start('initial');
  const actor = new CallActor({
    campaignId: checkpoint.campaign_id,
    targetCallId,
    targetName: checkpoint.target_name,
    goal: spec.goal,
    hardConstraints: spec.hard_constraints.map(describeHardConstraint),
    disclosureText: deps.disclosureText,
    sttHints: spec.stt_hints ?? [],
    initialBlackboard: blackboard,
    clock: deps.clock,
    llm: deps.llm,
    logger: deps.logger,
    coordinator: deps.coordinator,
    session: transport,
    ...(deps.eventBus !== undefined ? { eventBus: deps.eventBus } : {}),
    ...(spec.twilio_from_number !== undefined
      ? { callerIdE164: spec.twilio_from_number }
      : {}),
    ...(spec.fan_in_mode === 'COLLECT_AND_RANK' ? { collectContactDetails: true } : {}),
    enableFreightExceptionGate: spec.plugin_id === 'freight-swarm',
    ...(milestone !== undefined ? { milestone } : {}),
  });
  if (checkpoint.resume_anchor !== null) {
    actor.seedResumeSummary(checkpoint.resume_anchor.summary);
  }
  const relayActor = bindMediaStreamsVoiceActor(transport, actor);
  deps.actorRegistry.register(targetCallId, relayActor);
  deps.actorRegistry.bindSession(targetCallId, streamSid);
  return relayActor;
}
