import {
  CallActorToolCallSchema,
  type CallActorToolCall,
  type FreightMilestone,
  type SharedBlackboard,
} from '@swarm-voice/contracts';
import type { Clock } from '../../infra/clock.js';
import type { LlmGateway } from '../../infra/llm/llm-gateway.js';
import type { Logger } from '../../infra/logger.js';
import { deriveCallDirective } from '../coordinator/blackboard-builder.js';
import type { EventBus } from '../coordinator/event-bus.js';
import { classifyOpener, type OpenerCategory } from './opener-classifier.js';
import { isRemoteHoldPhrase } from './remote-hold-detector.js';
import {
  detectFreightException,
  type FreightExceptionMatch,
} from './freight-exception-detector.js';
import {
  assemblePrompt, buildRollingSummary, MAX_LOCAL_TURNS, type LocalTurn,
} from './prompt-assembler.js';
import {
  isKnownRelayErrorCode, isTokensPlayedInfoFrame, parseIncomingRelayFrame,
  parseLlmStreamChunk, serializeOutgoingRelayFrame, type RelayIncomingFrame,
  type RelayOutgoingFrame,
} from './relay-protocol.js';
import { SilenceWatchdog } from './silence-watchdog.js';
import {
  SequentialToolExecutor, type CoordinatorPort, type ToolExecutionContext,
  type ToolExecutionResult,
} from './tool-executor.js';

export const DISCLOSURE_SETTLE_MS = 1500;
export const DEFAULT_SILENCE_TIMEOUT_MS = 8000;
/** Fallback wait for `tokens-played` after a RED closing line. */
export const EXCEPTION_TTS_SAFETY_MS = 3000;

const FREIGHT_ESCALATION_CLOSING: Readonly<
  Record<'DIALING' | 'BUSY_SMS_FALLBACK', string>
> = {
  DIALING: 'I am transferring you to a dispatcher now. Please hold.',
  BUSY_SMS_FALLBACK:
    'Our dispatcher is on another line. I sent them a message and they will ' +
    'call you back shortly. Goodbye.',
};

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
  private blackboard: SharedBlackboard;
  private relaySessionId: string | undefined;
  private disclosureSent = false;
  private settleDeadlineMs: number | undefined;
  private openerCategory: OpenerCategory | undefined;
  private activeStreamAbort: AbortController | undefined;
  private inFlightAssistantIndex: number | undefined;
  private resumeSummary: string | undefined;
  private onRemoteHold = false;
  private holdUtterances: string[] = [];
  private exceptionEscalated = false;
  private escalationDispatched = false;
  private transferTtsPending = false;
  private tokensPlayedDeadlineMs: number | undefined;
  private escalationOutcome: 'DIALING' | 'BUSY_SMS_FALLBACK' | undefined;

  public constructor(options: CallActorOptions) {
    this.options = options;
    this.blackboard = options.initialBlackboard;
    this.watchdog = new SilenceWatchdog({
      clock: options.clock,
      silenceTimeoutMs: options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS,
    });
    this.toolExecutor = new SequentialToolExecutor(options.coordinator);
    this.unsubscribeEventBus = options.eventBus?.subscribeBlackboard(
      options.campaignId,
      (nextBlackboard) => { this.updateBlackboard(nextBlackboard); },
    );
  }

  public close(): void { this.unsubscribeEventBus?.(); }
  public getRelaySessionId(): string | undefined { return this.relaySessionId; }
  public getTurns(): readonly LocalTurn[] { return this.turns; }
  public getOpenerCategory(): OpenerCategory | undefined { return this.openerCategory; }
  public getBlackboard(): SharedBlackboard { return this.blackboard; }
  public updateBlackboard(next: SharedBlackboard): void { this.blackboard = next; }
  public seedResumeSummary(summary: string): void { this.resumeSummary = summary; }
  public isOnRemoteHold(): boolean { return this.onRemoteHold; }
  public getHoldUtterances(): readonly string[] { return this.holdUtterances; }

  public async handleFrame(raw: unknown): Promise<void> {
    const frame: RelayIncomingFrame = parseIncomingRelayFrame(raw);
    switch (frame.type) {
      case 'setup': this.handleSetup(frame.sessionId, frame.connectionType); return;
      case 'prompt': await this.handlePrompt(frame.voicePrompt); return;
      case 'interrupt': this.handleInterrupt(frame.utteranceUntilInterrupt); return;
      case 'dtmf': this.watchdog.cancel(); return;
      case 'speaker-events':
        this.handleSpeakerEvent(frame.event, frame.speaker, frame.status);
        return;
      case 'info':
        if (isTokensPlayedInfoFrame(frame)) {
          this.handleTokensPlayed();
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

  public onAmdHumanDetected(): void { this.emitDisclosureIfNeeded(); }

  public onMachineDetected(): void {
    if (this.activeStreamAbort !== undefined) {
      this.activeStreamAbort.abort();
      this.activeStreamAbort = undefined;
      this.inFlightAssistantIndex = undefined;
    }
  }

  public tickTimers(): void {
    if (
      this.transferTtsPending
      && !this.escalationDispatched
      && this.tokensPlayedDeadlineMs !== undefined
      && this.options.clock.nowMs() >= this.tokensPlayedDeadlineMs
    ) {
      this.finishEscalation();
    }
    if (!this.disclosureSent && this.settleDeadlineMs !== undefined &&
        this.options.clock.nowMs() >= this.settleDeadlineMs) {
      this.emitDisclosureIfNeeded();
    }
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

  public async executeTools(calls: readonly CallActorToolCall[]):
    Promise<readonly ToolExecutionResult[]> {
    const directive = deriveCallDirective(this.blackboard.status,
      this.blackboard.lock_state, this.blackboard.best_candidate,
      this.options.targetCallId);
    const refuseLock =
      (directive === 'HOLD_OFF_PENDING_LOCK' || directive === 'WIND_DOWN') &&
      calls.some((call) => call.tool === 'request_commit_lock');
    const results: ToolExecutionResult[] = [];
    for (const call of calls) {
      if (refuseLock && call.tool === 'request_commit_lock') {
        results.push({
          tool: call.tool, ok: false,
          detail: `Refused locally under directive ${directive}`,
        });
        continue;
      }
      const single = await this.toolExecutor.executeTurnTools([call], this.toolContext());
      results.push(...single);
      const enteredHold = single.some(
        (result) => result.tool === 'enter_remote_hold' && result.ok,
      );
      if (enteredHold) {
        this.beginRemoteHold();
      }
    }
    return results;
  }

  private toolContext(): ToolExecutionContext {
    return {
      campaignId: this.options.campaignId,
      targetCallId: this.options.targetCallId,
      getBlackboard: () => this.blackboard,
      updateBlackboard: (next) => { this.blackboard = next; },
      sendDtmf: (digits) => { this.emit({ type: 'sendDigits', digits }); },
      sendNonInterruptibleText: (text) => {
        this.emit({
          type: 'text', token: text, last: true,
          interruptible: false, preemptible: false,
        });
      },
    };
  }

  private correlation(): Record<string, string> {
    return {
      campaign_id: this.options.campaignId,
      target_call_id: this.options.targetCallId,
    };
  }

  private handleSetup(sessionId: string,
    connectionType: 'initial' | 'reconnect' | undefined): void {
    this.relaySessionId = sessionId;
    if (this.options.sttHints.length > 0) {
      this.emit({ type: 'hints', hints: this.options.sttHints.join(',') });
    }
    if (connectionType === 'reconnect') {
      this.disclosureSent = true;
      this.settleDeadlineMs = undefined;
      return;
    }
    if (!this.disclosureSent) {
      this.settleDeadlineMs = this.options.clock.nowMs() + DISCLOSURE_SETTLE_MS;
    }
  }

  private rollingSummary(): string | undefined {
    const parts: string[] = [];
    if (this.resumeSummary !== undefined) { parts.push(this.resumeSummary); }
    if (this.turns.length > MAX_LOCAL_TURNS) {
      const overflow = this.turns.slice(0, this.turns.length - MAX_LOCAL_TURNS);
      parts.push(buildRollingSummary(overflow));
    }
    return parts.length > 0 ? parts.join(' ') : undefined;
  }

  private async handleHoldPrompt(
    voicePrompt: string,
    holdPhrase: boolean,
  ): Promise<boolean> {
    if (!this.onRemoteHold && !holdPhrase) { return false; }
    this.watchdog.cancel();
    this.turns.push({ role: 'user', content: voicePrompt });
    this.holdUtterances.push(voicePrompt);
    if (holdPhrase) {
      if (!this.onRemoteHold) {
        this.beginRemoteHold();
        try {
          await this.options.coordinator.enterRemoteHold({
            campaignId: this.options.campaignId,
            targetCallId: this.options.targetCallId,
            reason: voicePrompt.slice(0, 200),
          });
        } catch (err: unknown) {
          this.options.logger.warn(
            { ...this.correlation(), err, event: 'remote_hold_entry_failed' },
            'Failed to persist remote hold entry',
          );
        }
      }
      return true;
    }
    this.onRemoteHold = false;
    this.emitConfig(false);
    try {
      await this.options.coordinator.resumeRemoteHold({
        campaignId: this.options.campaignId,
        targetCallId: this.options.targetCallId,
      });
    } catch (err: unknown) {
      this.options.logger.warn(
        { ...this.correlation(), err, event: 'remote_hold_resume_failed' },
        'Failed to persist remote hold resume',
      );
    }
    this.emit({
      type: 'text',
      token: 'Thanks for holding. I am still here; let us continue.',
      last: true,
      interruptible: true,
      preemptible: true,
    });
    return true;
  }

  private beginRemoteHold(): void {
    if (this.onRemoteHold) { return; }
    this.onRemoteHold = true;
    this.watchdog.cancel();
    this.emitConfig(true);
  }

  private emitConfig(hold: boolean): void {
    this.emit({
      type: 'config',
      session: {
        speechTimeout: hold ? '5000' : '2000',
        turnMinSilence: hold ? '1500' : '300',
      },
    });
  }

  private async handlePrompt(voicePrompt: string): Promise<void> {
    const holdPhrase = isRemoteHoldPhrase(voicePrompt);
    if (this.onRemoteHold || holdPhrase) {
      await this.handleHoldPrompt(voicePrompt, holdPhrase);
      return;
    }
    this.watchdog.cancel();
    this.emitDisclosureIfNeeded();
    if (this.activeStreamAbort !== undefined) {
      this.activeStreamAbort.abort();
      this.activeStreamAbort = undefined;
      this.inFlightAssistantIndex = undefined;
    }
    if (this.openerCategory === undefined) {
      this.openerCategory = classifyOpener(voicePrompt);
    }
    this.turns.push({ role: 'user', content: voicePrompt });
    if (this.exceptionEscalated) {
      return;
    }
    if (
      this.options.enableFreightExceptionGate === true
      && !this.exceptionEscalated
    ) {
      const detected = detectFreightException(this.turns);
      if (detected !== null) {
        await this.escalateFreightException(detected);
        return;
      }
    }
    const summary = this.rollingSummary();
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
    if (this.inFlightAssistantIndex !== undefined) {
      this.turns[this.inFlightAssistantIndex] = {
        role: 'assistant', content: utteranceUntilInterrupt,
      };
      this.inFlightAssistantIndex = undefined;
    } else if (this.turns.length > 0) {
      const lastIdx = this.turns.length - 1;
      if (this.turns[lastIdx]?.role === 'assistant') {
        this.turns[lastIdx] = { role: 'assistant', content: utteranceUntilInterrupt };
      }
    }
  }

  private async escalateFreightException(
    detected: FreightExceptionMatch,
  ): Promise<void> {
    this.exceptionEscalated = true;
    const options = this.options;
    const facts: ReadonlyArray<readonly [string, string]> = [
      ['load_status', 'RED'],
      ['escalation_reason', detected.category],
    ];
    for (const [factKey, factValue] of facts) {
      try {
        const reported = await options.coordinator.reportFact({
          campaignId: options.campaignId,
          targetCallId: options.targetCallId,
          factKey,
          factValue,
          confidence: 1,
        });
        this.blackboard = reported.blackboard;
      } catch (err: unknown) {
        options.logger.warn(
          { ...this.correlation(), err, event: 'freight_fact_report_failed', factKey },
          'Failed to report freight exception fact',
        );
      }
    }

    let outcome: 'DIALING' | 'BUSY_SMS_FALLBACK' = 'BUSY_SMS_FALLBACK';
    try {
      outcome = await options.coordinator.escalateToUser({
        campaignId: options.campaignId,
        targetCallId: options.targetCallId,
        missingFactKeys: [detected.category],
        reason: `Driver reported ${detected.category}: ${detected.evidence}`,
      });
    } catch (err: unknown) {
      options.logger.warn(
        { ...this.correlation(), err, event: 'freight_escalation_failed' },
        'Failed to escalate freight exception to the broker',
      );
    }

    this.escalationOutcome = outcome;
    this.transferTtsPending = true;
    this.tokensPlayedDeadlineMs =
      options.clock.nowMs() + EXCEPTION_TTS_SAFETY_MS;
    this.emit({
      type: 'text',
      token: FREIGHT_ESCALATION_CLOSING[outcome],
      last: true,
      interruptible: false,
      preemptible: false,
    });
  }

  private handleTokensPlayed(): void {
    if (this.transferTtsPending) {
      this.finishEscalation();
    }
  }

  private finishEscalation(): void {
    if (this.escalationDispatched) {
      return;
    }
    this.escalationDispatched = true;
    this.transferTtsPending = false;
    this.tokensPlayedDeadlineMs = undefined;
    if (this.escalationOutcome === 'BUSY_SMS_FALLBACK') {
      this.emit({ type: 'end' });
    }
  }

  private handleSpeakerEvent(
    event: 'agentSpeaking' | 'agentSpeechEnd' | 'clientSpeaking' | 'clientSpeechEnd' | undefined,
    speaker: 'agent' | 'client' | undefined,
    status: 'started' | 'ended' | undefined,
  ): void {
    const isAgentEnded =
      event === 'agentSpeechEnd' || (speaker === 'agent' && status === 'ended');
    if (isAgentEnded) { this.watchdog.arm(); return; }
    const isClientSpeaking =
      event === 'clientSpeaking' || (speaker === 'client' && status === 'started');
    if (isClientSpeaking) { this.watchdog.cancel(); }
  }

  private emitDisclosureIfNeeded(): void {
    if (this.disclosureSent) { return; }
    this.disclosureSent = true;
    this.settleDeadlineMs = undefined;
    this.emit({
      type: 'text', token: this.options.disclosureText, last: true,
      interruptible: false, preemptible: false,
    });
  }

  private emit(frame: RelayOutgoingFrame): void {
    this.options.sendFrame(serializeOutgoingRelayFrame(frame));
  }
}
