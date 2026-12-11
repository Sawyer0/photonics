import {
  CallActorToolCallSchema,
  type CallActorToolCall,
  type FreightMilestone,
  type SharedBlackboard,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import type { EventBus } from '../coordinator/event-bus.js';
import { CallToolFlow } from './call-tool-flow.js';
import { FreightCallFlow } from './freight-call-flow.js';
import { classifyOpener, type OpenerCategory } from './opener-classifier.js';
import {
  assemblePrompt, buildRollingContext, type LocalTurn,
} from './prompt-assembler.js';
import { applyInterruptTruncation } from './interrupt-truncation.js';
import {
  isKnownRelayErrorCode, isTokensPlayedInfoFrame, parseIncomingRelayFrame,
  parseLlmStreamChunk, serializeOutgoingRelayFrame, type RelayIncomingFrame,
  type RelayOutgoingFrame,
} from './relay-protocol.js';
import { RelaySessionFlow } from './relay-session-flow.js';
import { RemoteHoldFlow } from './remote-hold-flow.js';
import { isRemoteHoldPhrase } from './remote-hold-detector.js';
import { SilenceWatchdog } from './silence-watchdog.js';
import { SequentialToolExecutor, type CoordinatorPort, type ToolExecutionResult } from './tool-executor.js';

export { DISCLOSURE_SETTLE_MS } from './relay-session-flow.js';
export { EXCEPTION_TTS_SAFETY_MS } from './freight-call-flow.js';

export const DEFAULT_SILENCE_TIMEOUT_MS = 8000;

export interface CallActorOptions {
  readonly campaignId: string;
  readonly targetCallId: string;
  readonly targetName: string;
  readonly goal: string;
  readonly hardConstraints: readonly string[];
  readonly disclosureText: string;
  readonly sttHints: readonly string[];
  readonly initialBlackboard: SharedBlackboard;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly logger: Logger;
  readonly coordinator: CoordinatorPort;
  readonly sendFrame: (serializedFrame: string) => void;
  readonly silenceTimeoutMs?: number;
  readonly eventBus?: EventBus;
  readonly callerIdE164?: string;
  readonly collectContactDetails?: boolean;
  /** Enables the deterministic pre-LLM freight exception gate. */
  readonly enableFreightExceptionGate?: boolean;
  /** Freight milestone script injected into Zone 1. */
  readonly milestone?: FreightMilestone;
}

export class CallActor {
  private readonly options: CallActorOptions;
  private readonly watchdog: SilenceWatchdog;
  private readonly toolExecutor: SequentialToolExecutor;
  private readonly turns: LocalTurn[] = [];
  private readonly unsubscribeEventBus: (() => void) | undefined;
  private readonly sessionFlow: RelaySessionFlow;
  private readonly remoteHold: RemoteHoldFlow;
  private readonly toolFlow: CallToolFlow;
  private readonly freightFlow: FreightCallFlow | undefined;
  private blackboard: SharedBlackboard;
  private openerCategory: OpenerCategory | undefined;
  private activeStreamAbort: AbortController | undefined;
  private inFlightAssistantIndex: number | undefined;
  private resumeSummary: string | undefined;

  public constructor(options: CallActorOptions) {
    this.options = options;
    this.blackboard = options.initialBlackboard;
    this.watchdog = new SilenceWatchdog({
      clock: options.clock,
      silenceTimeoutMs: options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS,
    });
    this.toolExecutor = new SequentialToolExecutor(options.coordinator);
    this.sessionFlow = new RelaySessionFlow({
      clock: options.clock,
      sttHints: options.sttHints,
      disclosureText: options.disclosureText,
      watchdog: this.watchdog,
      emit: (frame) => { this.emit(frame); },
    });
    this.remoteHold = new RemoteHoldFlow({
      campaignId: options.campaignId,
      targetCallId: options.targetCallId,
      coordinator: options.coordinator,
      logger: options.logger,
      watchdog: this.watchdog,
      turns: this.turns,
      emit: (frame) => { this.emit(frame); },
    });
    this.toolFlow = new CallToolFlow({
      campaignId: options.campaignId,
      targetCallId: options.targetCallId,
      getBlackboard: () => this.blackboard,
      setBlackboard: (next) => { this.blackboard = next; },
      emit: (frame) => { this.emit(frame); },
      beginRemoteHold: () => { this.remoteHold.begin(); },
      executor: this.toolExecutor,
      coordinator: options.coordinator,
      clock: options.clock,
      logger: options.logger,
    });
    this.freightFlow = options.enableFreightExceptionGate === true
      ? new FreightCallFlow({
          campaignId: options.campaignId,
          targetCallId: options.targetCallId,
          clock: options.clock,
          logger: options.logger,
          coordinator: options.coordinator,
          emit: (frame) => { this.emit(frame); },
          getBlackboard: () => this.blackboard,
          setBlackboard: (next) => { this.blackboard = next; },
        })
      : undefined;
    this.unsubscribeEventBus = options.eventBus?.subscribeBlackboard(
      options.campaignId,
      (nextBlackboard) => { this.updateBlackboard(nextBlackboard); },
    );
  }
  public close(): void { this.unsubscribeEventBus?.(); }
  public getRelaySessionId(): string | undefined { return this.sessionFlow.getRelaySessionId(); }
  public getTurns(): readonly LocalTurn[] { return this.turns; }
  public getOpenerCategory(): OpenerCategory | undefined { return this.openerCategory; }
  public getBlackboard(): SharedBlackboard { return this.blackboard; }
  public updateBlackboard(next: SharedBlackboard): void { this.blackboard = next; }
  public seedResumeSummary(summary: string): void { this.resumeSummary = summary; }
  public isOnRemoteHold(): boolean { return this.remoteHold.isOnRemoteHold(); }
  public getHoldUtterances(): readonly string[] { return this.remoteHold.getHoldUtterances(); }

  public async handleFrame(raw: unknown): Promise<void> {
    const frame: RelayIncomingFrame = parseIncomingRelayFrame(raw);
    switch (frame.type) {
      case 'setup':
        this.sessionFlow.handleSetup(frame.sessionId, frame.connectionType);
        return;
      case 'prompt': await this.handlePrompt(frame.voicePrompt); return;
      case 'interrupt': this.handleInterrupt(frame.utteranceUntilInterrupt); return;
      case 'dtmf': this.watchdog.cancel(); return;
      case 'speaker-events':
        this.sessionFlow.handleSpeakerEvent(frame.event, frame.speaker, frame.status);
        return;
      case 'info':
        if (isTokensPlayedInfoFrame(frame)) {
          this.freightFlow?.handleTokensPlayed();
        }
        this.options.logger.debug(
          { ...this.correlation(), event: 'relay_info', name: frame.name },
          'ConversationRelay info frame');
        return;
      case 'error':
        this.options.logger.warn(
          {
            ...this.correlation(), event: 'relay_error', code: frame.code,
            known_code: isKnownRelayErrorCode(frame.code),
            description: frame.description,
          },
          'ConversationRelay error frame',
        );
        return;
    }
  }

  public onAmdHumanDetected(): void { this.sessionFlow.onAmdHumanDetected(); }

  public onMachineDetected(): void {
    this.activeStreamAbort?.abort();
    this.activeStreamAbort = undefined;
    this.inFlightAssistantIndex = undefined;
  }

  public tickTimers(): void {
    this.toolFlow.tick();
    this.freightFlow?.tick(this.options.clock.nowMs());
    this.sessionFlow.tickDisclosure(this.options.clock.nowMs());
    const action = this.watchdog.tick();
    if (action === 'PROMPT_CHECK_IN') {
      this.emit({
        type: 'text', token: 'Are you still there?', last: true,
        interruptible: true, preemptible: true,
      });
    } else if (action === 'CLOSE_GRACEFULLY') {
      this.emit({ type: 'end' });
    }
  }

  public executeTools(calls: readonly CallActorToolCall[]):
    Promise<readonly ToolExecutionResult[]> {
    return this.toolFlow.executeTools(calls);
  }
  private correlation(): Record<string, string> {
    return {
      campaign_id: this.options.campaignId,
      target_call_id: this.options.targetCallId,
    };
  }

  private async handlePrompt(voicePrompt: string): Promise<void> {
    const holdPhrase = isRemoteHoldPhrase(voicePrompt);
    if (this.remoteHold.isOnRemoteHold() || holdPhrase) {
      await this.remoteHold.handlePrompt(voicePrompt, holdPhrase);
      return;
    }
    this.watchdog.cancel();
    this.sessionFlow.emitDisclosureIfNeeded();
    if (this.activeStreamAbort !== undefined) {
      this.activeStreamAbort.abort();
      this.activeStreamAbort = undefined;
      this.inFlightAssistantIndex = undefined;
    }
    if (this.openerCategory === undefined) {
      this.openerCategory = classifyOpener(voicePrompt);
    }
    this.turns.push({ role: 'user', content: voicePrompt });
    if (this.freightFlow !== undefined && await this.freightFlow.maybeHandle(this.turns)) {
      return;
    }
    const summary = buildRollingContext(this.resumeSummary, this.turns);
    const o = this.options;
    const assembled = assemblePrompt({
      goal: o.goal, targetName: o.targetName, targetCallId: o.targetCallId,
      hardConstraints: o.hardConstraints, turns: this.turns, blackboard: this.blackboard,
      ...(summary !== undefined ? { rollingSummary: summary } : {}),
      ...(o.callerIdE164 !== undefined ? { callerIdE164: o.callerIdE164 } : {}),
      ...(o.collectContactDetails !== undefined
        ? { collectContactDetails: o.collectContactDetails }
        : {}),
      ...(o.milestone !== undefined ? { milestone: o.milestone } : {}),
    });

    const controller = new AbortController();
    this.activeStreamAbort = controller;
    const assistantIdx = this.turns.length;
    this.turns.push({ role: 'assistant', content: '' });
    this.inFlightAssistantIndex = assistantIdx;

    let accumulated = '';
    let emittedText = false;
    try {
      for await (const chunk of o.llm.streamChat({
        messages: assembled.messages, signal: controller.signal,
      })) {
        if (controller.signal.aborted) { break; }
        const parsed = parseLlmStreamChunk(chunk);
        if (parsed.text.length > 0) {
          accumulated += parsed.text;
          this.turns[assistantIdx] = { role: 'assistant', content: accumulated };
          this.emitTurnText(parsed.text, false);
          emittedText = true;
        }
        if (parsed.toolCalls !== undefined && parsed.toolCalls.length > 0) {
          const actorCalls = parsed.toolCalls
            .map((call) => CallActorToolCallSchema.safeParse(call))
            .filter((parsedCall) => parsedCall.success)
            .map((parsedCall) => parsedCall.data);
          if (actorCalls.length > 0) {
            await this.executeTools(actorCalls);
          }
        }
      }
      if (!controller.signal.aborted && emittedText) {
        this.emitTurnText('', true);
      }
    } catch (err: unknown) {
      if (!controller.signal.aborted) { throw err; }
    } finally {
      if (this.activeStreamAbort === controller) {
        this.activeStreamAbort = undefined; this.inFlightAssistantIndex = undefined;
      }
    }
  }

  private emitTurnText(token: string, last: boolean): void {
    this.emit({
      type: 'text', token, last, interruptible: true, preemptible: true,
    });
  }

  private handleInterrupt(utteranceUntilInterrupt: string): void {
    this.watchdog.cancel();
    if (this.activeStreamAbort !== undefined) {
      this.activeStreamAbort.abort();
      this.activeStreamAbort = undefined;
    }
    this.inFlightAssistantIndex = applyInterruptTruncation({
      utteranceUntilInterrupt,
      turns: this.turns,
      inFlightAssistantIndex: this.inFlightAssistantIndex,
    });
  }
  private emit(frame: RelayOutgoingFrame): void {
    this.options.sendFrame(serializeOutgoingRelayFrame(frame));
  }
}
