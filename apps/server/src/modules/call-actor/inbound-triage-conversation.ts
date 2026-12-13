import type {
  ActorMode,
  InboundTriageToolCall,
} from "@swarm-voice/contracts";
import { InboundTriageToolCallSchema } from "@swarm-voice/contracts";
import type { LlmGateway, LlmStreamChunk } from "../../infra/llm/llm-gateway.js";
import type { Logger } from "../../infra/logger.js";
import {
  buildTriageSystemPrompt,
  triageToolDeclarations,
} from "./inbound-triage-prompt.js";
import type {
  CallbackRecoveryView,
  CallerDriverProfileView,
  InboundTriagePort,
} from "./inbound-triage-port.js";
import { executeTriageTool } from "./inbound-triage-tools.js";
import type { VoiceSession } from "./voice-session.js";

const MAX_TOOL_ROUNDS = 2;

export interface TriageTurn {
  readonly role: "user" | "assistant" | "tool";
  readonly content: string;
}

export interface TriageConversationLoopDeps {
  readonly mode: ActorMode;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly llm: LlmGateway;
  readonly port: InboundTriagePort;
  readonly logger: Logger;
  readonly session: VoiceSession;
  readonly turns: TriageTurn[];
  readonly isPinVerified: () => boolean;
  readonly verifyPin: (pin: string) => Promise<void>;
  readonly handleRecoveredCallback: (view: CallbackRecoveryView) => string;
  readonly getDriverProfile: () => CallerDriverProfileView | undefined;
  readonly isDelegated: () => boolean;
  readonly cancelWatchdog: () => void;
  readonly emitText: (token: string, last: boolean) => void;
}

/** Runs one triage LLM exchange, including bounded tool rounds. */
export class TriageConversationLoop {
  private readonly deps: TriageConversationLoopDeps;

  public constructor(deps: TriageConversationLoopDeps) {
    this.deps = deps;
  }

  public async run(): Promise<void> {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const toolCalls: InboundTriageToolCall[] = [];
      let text = "";
      for await (const chunk of this.streamChat()) {
        const parsed = this.deps.session.parseStreamChunk(chunk);
        text += parsed.text;
        for (const call of parsed.toolCalls ?? []) {
          const triage = InboundTriageToolCallSchema.safeParse(call);
          if (triage.success) { toolCalls.push(triage.data); }
        }
      }
      if (text.length > 0) {
        this.deps.turns.push({ role: "assistant", content: text });
        this.deps.emitText(text, true);
      }
      if (toolCalls.length === 0) { return; }
      for (const call of toolCalls) {
        const result = await executeTriageTool(call, {
          port: this.deps.port,
          logger: this.deps.logger,
          verifyPin: (pin) => this.deps.verifyPin(pin),
          isPinVerified: () => this.deps.isPinVerified(),
          handleRecoveredCallback: (view) => this.deps.handleRecoveredCallback(view),
        });
        this.deps.turns.push({
          role: "tool",
          content: `${call.tool}: ${result.summary}`,
        });
        if (this.deps.isDelegated()) {
          // The rebound counterparty actor owns the rest of the conversation.
          this.deps.cancelWatchdog();
          return;
        }
        if (result.endCall) {
          void this.deps.session.end();
          return;
        }
      }
    }
  }

  private streamChat(): AsyncIterable<LlmStreamChunk> {
    const driverProfile = this.deps.getDriverProfile();
    return this.deps.llm.streamChat({
      messages: [
        {
          role: "system",
          content: buildTriageSystemPrompt({
            mode: this.deps.mode,
            callerNumber: this.deps.callerNumber,
            twilioNumber: this.deps.twilioNumber,
            pinVerified: this.deps.isPinVerified(),
            ...(driverProfile !== undefined ? { driverProfile } : {}),
          }),
        },
        ...this.deps.turns.map((turn) => ({ role: turn.role, content: turn.content })),
      ],
      tools: triageToolDeclarations({
        mode: this.deps.mode,
        pinVerified: this.deps.isPinVerified(),
      }),
    });
  }
}
