import type { InboundTriageToolCall } from "@swarm-voice/contracts";
import type {
  CallbackRecoveryView,
  InboundTriagePort,
} from "./inbound-triage-port.js";
import type { Logger } from "../../infra/logger.js";

export interface TriageToolOutcome {
  readonly summary: string;
  readonly endCall: boolean;
}

function outcome(summary: string, endCall = false): TriageToolOutcome {
  return { summary, endCall };
}

export interface TriageToolContext {
  readonly port: InboundTriagePort;
  readonly logger: Logger;
  verifyPin(pin: string): Promise<void>;
  isPinVerified(): boolean;
  handleRecoveredCallback(view: CallbackRecoveryView): string;
}

export async function executeTriageTool(
  call: InboundTriageToolCall,
  context: TriageToolContext,
): Promise<TriageToolOutcome> {
  switch (call.tool) {
    case "verify_user_pin":
      await context.verifyPin(call.pin);
      return outcome(
        context.isPinVerified() ? "PIN verified" : "PIN not verified",
      );
    case "check_user_swarms": {
      const status = await context.port.getAuthorizedSwarmStatus();
      return outcome(
        status === null
          ? "No authorized campaign"
          : `${status.status}; best candidate ${status.bestCandidateName ?? "none"}; ` +
              `${status.openHitlCount} open questions`,
      );
    }
    case "resolve_hitl_voice": {
      const result = await context.port.resolveHitlVoice(
        call.facts,
        call.summary,
      );
      return outcome(
        result.resolved
          ? "Question resolved"
          : `Not resolved: ${result.reason}`,
      );
    }
    case "recover_callback":
      return outcome(
        context.handleRecoveredCallback(
          await context.port.recoverCallback({
          ...(call.contact_name !== undefined
            ? { contactName: call.contact_name }
            : {}),
          ...(call.reference_id !== undefined
            ? { referenceId: call.reference_id }
            : {}),
            ...(call.topic !== undefined ? { topic: call.topic } : {}),
          }),
        ),
      );
    case "start_voice_launch": {
      if (!call.confirmed) {
        return outcome("Ask the caller to confirm the goal and targets first");
      }
      const result = await context.port.startVoiceLaunch({
        goal: call.goal,
        targets: call.targets,
        confirmed: call.confirmed,
      });
      return result.accepted
        ? outcome(
            "Verification call will start; ending the inbound call",
            true,
          )
        : outcome(`Launch rejected: ${result.reason}`);
    }
  }
}
