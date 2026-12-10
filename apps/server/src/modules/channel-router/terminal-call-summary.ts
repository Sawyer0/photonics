import type { CampaignStatus, FanInMode, NearMissSummary } from "@swarm-voice/contracts";

export interface TerminalCallSummaryInput {
  readonly status: CampaignStatus;
  readonly fanInMode: FanInMode;
  readonly bestCandidateName: string | null;
  readonly confirmationRef: string | null;
  readonly nearMisses: readonly NearMissSummary[];
}

/**
 * Builds one short spoken sentence for the owner's terminal-result call.
 * It never enumerates turn-by-turn progress; details stay in the Control Room.
 */
export function buildTerminalCallSummary(
  input: TerminalCallSummaryInput,
): string {
  if (input.status === "BOOKED") {
    const candidate =
      input.bestCandidateName !== null ? ` for ${input.bestCandidateName}` : "";
    const reference =
      input.confirmationRef !== null
        ? ` Confirmation ${input.confirmationRef}.`
        : "";
    return `Your campaign booked${candidate}.${reference} Details are in the Control Room.`;
  }
  if (input.status === "COMPLETED" && input.fanInMode === "INFO_ONLY") {
    return (
      'Your information-only campaign finished gathering results. ' +
      'Details are in the Control Room.'
    );
  }
  if (input.nearMisses.length > 0) {
    const closest = input.nearMisses[0];
    const name = closest?.target_name ?? "one offer";
    return (
      'Your campaign finished without an exact match. ' +
      `The closest offer was ${name}. Review it in the Control Room.`
    );
  }
  if (input.status === "CANCELLED") {
    return 'Your campaign was cancelled. Details are in the Control Room.';
  }
  return 'Your campaign finished without a match. Details are in the Control Room.';
}
