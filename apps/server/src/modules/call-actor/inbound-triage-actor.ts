import type {
  ActorMode,
  InboundTriageToolCall,
} from "@swarm-voice/contracts";
import { InboundTriageToolCallSchema } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { LlmGateway, LlmStreamChunk } from "../../infra/llm/llm-gateway.js";
import type { Logger } from "../../infra/logger.js";
import { parseTriageStreamChunk } from "./relay-protocol.js";
import {
  buildTriageGreeting,
  buildTriageSystemPrompt,
  triageToolDeclarations,
} from "./inbound-triage-prompt.js";
import type {
  CallbackRecoveryView,
  CounterpartyActorFactory,
  InboundTriagePort,
  RebindableVoiceActor,
} from "./inbound-triage-port.js";
import { SilenceWatchdog } from "./silence-watchdog.js";
import { executeTriageTool } from "./inbound-triage-tools.js";
import { TriagePinGate } from "./inbound-triage-pin.js";
import type { VoiceSession } from "./voice-session.js";

const MAX_TOOL_ROUNDS = 2;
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

interface TriageTurn {
  readonly role: "user" | "assistant" | "tool";
  readonly content: string;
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
  private readonly turns: TriageTurn[] = [];
  private sessionId: string | undefined;
  private delegated: RebindableVoiceActor | undefined;
  private bindingTargetName: string | undefined;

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
    await this.runLlmRounds();
  }

  private async runLlmRounds(): Promise<void> {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const toolCalls: InboundTriageToolCall[] = [];
      let text = "";
      for await (const chunk of this.streamChat()) {
        const parsed = parseTriageStreamChunk(chunk);
        text += parsed.text;
        for (const call of parsed.toolCalls ?? []) {
          const triage = InboundTriageToolCallSchema.safeParse(call);
          if (triage.success) { toolCalls.push(triage.data); }
        }
      }
      if (text.length > 0) {
        this.turns.push({ role: "assistant", content: text });
        this.emitText(text, true);
      }
      if (toolCalls.length === 0) { return; }
      for (const call of toolCalls) {
        const result = await executeTriageTool(call, {
          port: this.options.port,
          logger: this.options.logger,
          verifyPin: (pin) => this.pinGate.verify(pin),
          isPinVerified: () => this.pinGate.isVerified(),
          handleRecoveredCallback: (view) => this.handleRecoveredCallback(view),
        });
        this.turns.push({
          role: "tool",
          content: `${call.tool}: ${result.summary}`,
        });
        if (this.delegated !== undefined) {
          // The rebound counterparty actor owns the rest of the conversation.
          this.watchdog.cancel();
          return;
        }
        if (result.endCall) {
          void this.options.session.end();
          return;
        }
      }
    }
  }

  private streamChat(): AsyncIterable<LlmStreamChunk> {
    return this.options.llm.streamChat({
      messages: [
        {
          role: "system",
          content: buildTriageSystemPrompt({
            mode: this.options.mode,
            callerNumber: this.options.callerNumber,
            twilioNumber: this.options.twilioNumber,
            pinVerified: this.pinGate.isVerified(),
          }),
        },
        ...this.turns.map((turn) => ({ role: turn.role, content: turn.content })),
      ],
      tools: triageToolDeclarations({
        mode: this.options.mode,
        pinVerified: this.pinGate.isVerified(),
      }),
    });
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
