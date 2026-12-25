import type { ActorMode } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { LlmGateway } from "../../infra/llm/llm-gateway.js";
import type { Logger } from "../../infra/logger.js";
import { buildTriageGreeting } from "./inbound-triage-prompt.js";
import type {
  CallbackRecoveryView,
  CallerDriverProfileView,
  CounterpartyActorFactory,
  InboundTriagePort,
  RebindableVoiceActor,
} from "./inbound-triage-port.js";
import { SilenceWatchdog } from "./silence-watchdog.js";
import {
  TriageConversationLoop,
  type TriageTurn,
} from "./inbound-triage-conversation.js";
import { TriagePinGate } from "./inbound-triage-pin.js";
import type { VoiceSession } from "./voice-session.js";

const DEFAULT_SILENCE_TIMEOUT_MS = 8000;

export interface InboundTriageActorOptions {
  readonly mode: ActorMode;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly logger: Logger;
  readonly port: InboundTriagePort;
  readonly session: VoiceSession;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
  readonly silenceTimeoutMs?: number;
}

/**
 * Transport-neutral actor for inbound calls without a direct campaign route.
 * It gates campaign data behind the PIN and can rebind to a recovered callback
 * checkpoint without dropping the live call.
 */
export class InboundTriageActor {
  private readonly options: InboundTriageActorOptions;
  private readonly watchdog: SilenceWatchdog;
  private readonly pinGate: TriagePinGate;
  private readonly conversation: TriageConversationLoop;
  private readonly turns: TriageTurn[] = [];
  private sessionId: string | undefined;
  private delegated: RebindableVoiceActor | undefined;
  private bindingTargetName: string | undefined;
  private callerProfile: CallerDriverProfileView | undefined;

  public constructor(options: InboundTriageActorOptions) {
    this.options = options;
    this.watchdog = new SilenceWatchdog({
      clock: options.clock,
      silenceTimeoutMs: options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS,
    });
    this.pinGate = new TriagePinGate({
      port: options.port,
      logger: options.logger,
      emitText: (token, last) => { this.emitText(token, last); },
    });
    this.conversation = new TriageConversationLoop({
      mode: options.mode,
      callerNumber: options.callerNumber,
      twilioNumber: options.twilioNumber,
      llm: options.llm,
      port: options.port,
      logger: options.logger,
      session: options.session,
      turns: this.turns,
      isPinVerified: () => this.pinGate.isVerified(),
      verifyPin: (pin) => this.pinGate.verify(pin),
      handleRecoveredCallback: (view) => this.handleRecoveredCallback(view),
      getDriverProfile: () => this.callerProfile,
      isDelegated: () => this.delegated !== undefined,
      cancelWatchdog: () => { this.watchdog.cancel(); },
      emitText: (token, last) => { this.emitText(token, last); },
    });
    this.subscribeToSession(options.session);
  }

  public getSessionId(): string | undefined {
    return this.sessionId;
  }
  public isPinVerified(): boolean { return this.pinGate.isVerified(); }
  public isPinLocked(): boolean { return this.pinGate.isLocked(); }
  public isRebound(): boolean { return this.delegated !== undefined; }
  public onAmdHumanDetected(): void {
    this.delegated?.onAmdHumanDetected();
  }

  public enterNoteTakerMode(binding: { postNote(body: string): Promise<void> }): void {
    this.delegated?.enterNoteTakerMode?.(binding);
  }

  public async stopNoteTaker(): Promise<void> {
    await this.delegated?.stopNoteTaker?.();
  }
  public tickTimers(): void {
    if (this.delegated !== undefined) {
      this.delegated.tickTimers();
      return;
    }
    const action = this.watchdog.tick();
    if (action === "PROMPT_CHECK_IN") {
      this.emitText("Are you still there?", true);
    } else if (action === "CLOSE_GRACEFULLY") {
      void this.options.session.end();
    }
  }
  public close(): void {
    this.watchdog.cancel();
    this.delegated?.close();
  }

  private subscribeToSession(session: VoiceSession): void {
    session.onSetup((setup) => {
      this.sessionId = setup.sessionId;
      if (this.delegated !== undefined) {
        return;
      }
      this.emitText(
        buildTriageGreeting({
          mode: this.options.mode,
          ...(this.bindingTargetName !== undefined
            ? { bindingTargetName: this.bindingTargetName }
            : {}),
        }),
        true,
      );
    });
    session.onUtterance(async (text) => {
      if (this.delegated === undefined) {
        await this.handlePrompt(text);
      }
    });
    session.onDtmf((digit) => {
      if (this.delegated === undefined) {
        return this.pinGate.acceptDtmf(digit);
      }
      return undefined;
    });
    session.onInterrupt(() => {
      if (this.delegated === undefined) {
        this.watchdog.cancel();
      }
    });
    session.onSpeakerEvent((event) => {
      if (this.delegated !== undefined) {
        return;
      }
      if (event.event === "agentSpeechEnd") { this.watchdog.arm(); }
      if (event.event === "clientSpeaking") { this.watchdog.cancel(); }
    });
    session.onClose(() => { this.close(); });
  }

  private async handlePrompt(voicePrompt: string): Promise<void> {
    this.watchdog.cancel();
    if (!this.pinGate.isVerified() && !this.pinGate.isLocked()) {
      const spokenPin = this.pinGate.matchSpokenPin(voicePrompt);
      if (spokenPin !== undefined) {
        await this.pinGate.verify(spokenPin);
        return;
      }
    }
    this.turns.push({ role: "user", content: voicePrompt });
    if (this.callerProfile === undefined) {
      this.callerProfile = await this.options.port.resolveCallerProfile();
    }
    await this.conversation.run();
  }

  private handleRecoveredCallback(view: CallbackRecoveryView): string {
    if (view.kind === "NONE") {
      return "No matching campaign; offer to start a new swarm";
    }
    if (view.kind === "AMBIGUOUS") {
      return (
        "Ask one short disambiguating question (reference ID, last name, " +
        "or topic); do not reveal campaign details"
      );
    }
    if (view.kind === "CLOSED") {
      return "Matched campaign is already closed; give polite closure";
    }
    if (view.checkpoint === undefined || view.blackboard === undefined) {
      return "Matched campaign is missing its checkpoint";
    }
    this.bindingTargetName = view.checkpoint.target_name;
    if (this.options.createCounterpartyActor !== undefined) {
      this.delegated = this.options.createCounterpartyActor(
        {
          checkpoint: view.checkpoint,
          blackboard: view.blackboard,
          goal: view.goal ?? view.checkpoint.target_name,
          hardConstraints: view.hardConstraints ?? [],
          sttHints: view.sttHints ?? [],
          ...(view.pluginId !== undefined ? { pluginId: view.pluginId } : {}),
          ...(view.milestone !== undefined ? { milestone: view.milestone } : {}),
        },
        this.options.session,
      );
    }
    return "Matched callback; continue in the same call without repeating details";
  }

  private emitText(token: string, last: boolean): void {
    void this.options.session
      .speak({ token, last, interruptible: true, preemptible: true })
      .catch((err: unknown) => {
        this.options.logger.warn(
          { err, event: "triage_speak_failed" },
          "Failed to speak triage text",
        );
      });
  }
}
