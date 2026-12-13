import type { EscalationQueueState } from "@swarm-voice/contracts";

function assertNever(value: never): never {
  throw new Error(`Unhandled queue state: ${String(value)}`);
}

/** Human-readable state table; an unknown state is a compile-time failure. */
export function describeQueueState(state: EscalationQueueState): string {
  switch (state) {
    case "QUEUED":
      return "waiting";
    case "CLAIMED":
      return "with a dispatcher";
    case "CLOSED":
      return "closed";
    default:
      return assertNever(state);
  }
}
