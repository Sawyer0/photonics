import type {
  ActorMode,
  InboundTriageToolCall,
} from "@swarm-voice/contracts";
import { InboundTriageToolCallSchema } from "@swarm-voice/contracts";
import type { Clock } from "../../infra/clock.js";
import type { LlmGateway, LlmStreamChunk } from "../../infra/llm/llm-gateway.js";
import type { Logger } from "../../infra/logger.js";
import {
  parseIncomingRelayFrame,
  parseTriageStreamChunk,
  serializeOutgoingRelayFrame,
  type RelayIncomingFrame,
  type RelayOutgoingFrame,
} from "./relay-protocol.js";
import {
  buildTriageGreeting,
  buildTriageSystemPrompt,
  triageToolDeclarations,
} from "./inbound-triage-prompt.js";
import type {
  CallbackRecoveryView,
  CounterpartyActorFactory,
  InboundTriagePort,
  RebindableRelayActor,
} from "./inbound-triage-port.js";
import { SilenceWatchdog } from "./silence-watchdog.js";
import { executeTriageTool } from "./inbound-triage-tools.js";

const MAX_TOOL_ROUNDS = 2;
const PIN_LENGTH = 4;
// Only a whole utterance that is a 4-digit PIN counts; ordinary speech such
// as "we have an opening at 10:30" must still reach the LLM.
const SPOKEN_PIN_PATTERN =
  /^\s*(?:my\s+)?(?:pin\s*(?:is)?\s*)?(\d)[\s,.-]*(\d)[\s,.-]*(\d)[\s,.-]*(\d)\s*$/iu;
const DEFAULT_SILENCE_TIMEOUT_MS = 8000;

export interface InboundTriageActorOptions {
  readonly mode: ActorMode;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly clock: Clock;
  readonly llm: LlmGateway;
  readonly logger: Logger;
  readonly port: InboundTriagePort;
  readonly sendFrame: (serializedFrame: string) => void;
  readonly createCounterpartyActor?: CounterpartyActorFactory;
  readonly silenceTimeoutMs?: number;
}

interface TriageTurn {
  readonly role: "user" | "assistant" | "tool";
  readonly content: string;
}

/**
 * ConversationRelay actor for inbound calls without a direct campaign route.
 * It gates campaign data behind the PIN and can rebind to a recovered callback
 * checkpoint without dropping the live call.
 */
export class InboundTriageActor implements RebindableRelayActor {
  private readonly options: InboundTriageActorOptions;
  private readonly watchdog: SilenceWatchdog;
  private readonly turns: TriageTurn[] = [];
  private relaySessionId: string | undefined;
  private pinBuffer = "";
  private pinVerified = false;
  private pinLocked = false;
  private delegated: RebindableRelayActor | undefined;
  private bindingTargetName: string | undefined;

  public constructor(options: InboundTriageActorOptions) {
    this.options = options;
    this.watchdog = new SilenceWatchdog({
      clock: options.clock,
      silenceTimeoutMs: options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS,
    });
  }

  public getRelaySessionId(): string | undefined {
    return this.relaySessionId;
  }
  public isPinVerified(): boolean { return this.pinVerified; }
  public isPinLocked(): boolean { return this.pinLocked; }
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
      this.emit({ type: "end" });
    }
  }
  public close(): void {
    this.watchdog.cancel();
    this.delegated?.close();
  }

  public async handleFrame(raw: unknown): Promise<void> {
    const frame: RelayIncomingFrame = parseIncomingRelayFrame(raw);
    if (frame.type === "setup") {
      this.relaySessionId = frame.sessionId;
      if (this.delegated !== undefined) {
        await this.delegated.handleFrame(raw);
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
      return;
    }
    if (this.delegated !== undefined) {
      await this.delegated.handleFrame(raw);
      return;
    }
    switch (frame.type) {
      case "dtmf":
        await this.handleDtmf(frame.digit);
        return;
      case "prompt":
        await this.handlePrompt(frame.voicePrompt);
        return;
      case "interrupt":
        this.watchdog.cancel();
        return;
      case "speaker-events":
        if (frame.event === "agentSpeechEnd") { this.watchdog.arm(); }
        if (frame.event === "clientSpeaking") { this.watchdog.cancel(); }
        return;
      default:
        return;
    }
  }

  private async handleDtmf(digit: string): Promise<void> {
    if (this.pinVerified || this.pinLocked) { return; }
    this.pinBuffer += digit.replace(/\D/gu, "");
    if (this.pinBuffer.length >= PIN_LENGTH) {
      const pin = this.pinBuffer.slice(0, PIN_LENGTH);
      this.pinBuffer = "";
      await this.verifyPin(pin);
    }
  }

  private async verifyPin(pin: string): Promise<void> {
    try {
      const result = await this.options.port.verifyCampaignPin(pin);
      if (result.verified) {
        this.pinVerified = true;
        this.emitText(
          "Thank you. I have verified your campaign. What would you like to do?",
          true,
        );
        return;
      }
      if (result.locked) {
        this.pinLocked = true;
        this.emitText(
          "I cannot verify that PIN on this call. Please use the web Control Room. Goodbye.",
          true,
        );
        return;
      }
      this.emitText("That PIN did not match. Please try again.", true);
    } catch (err: unknown) {
      this.options.logger.warn(
        { err, event: "triage_pin_verification_failed" },
        "PIN verification failed",
      );
      this.emitText("I could not verify that PIN right now. Please try again.", true);
    }
  }

  private async handlePrompt(voicePrompt: string): Promise<void> {
    this.watchdog.cancel();
    if (!this.pinVerified && !this.pinLocked) {
      const spokenPin = SPOKEN_PIN_PATTERN.exec(voicePrompt);
      if (spokenPin !== null) {
        await this.verifyPin(spokenPin.slice(1, 5).join(""));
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
          verifyPin: (pin) => this.verifyPin(pin),
          isPinVerified: () => this.pinVerified,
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
          this.emit({ type: "end" });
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
            pinVerified: this.pinVerified,
          }),
        },
        ...this.turns.map((turn) => ({ role: turn.role, content: turn.content })),
      ],
      tools: triageToolDeclarations({
        mode: this.options.mode,
        pinVerified: this.pinVerified,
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
        this.options.sendFrame,
      );
    }
    return "Matched callback; continue in the same call without repeating details";
  }

  private emitText(token: string, last: boolean): void {
    this.emit({
      type: "text",
      token,
      last,
      interruptible: true,
      preemptible: true,
    });
  }

  private emit(frame: RelayOutgoingFrame): void {
    this.options.sendFrame(serializeOutgoingRelayFrame(frame));
  }
}
