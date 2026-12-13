import type { ActorMode } from "@swarm-voice/contracts";
import type { LlmToolDeclaration } from "../../infra/llm/llm-gateway.js";
import type { CallerDriverProfileView } from "./inbound-triage-port.js";

const TRIAGE_RULES = [
  "You are Photonics on a live phone call.",
  "Keep answers short, spoken, and interruptible.",
  "Never read out campaign IDs, PINs, phone numbers, or internal details.",
  "Ask at most one clarifying question at a time.",
];

const MODE_INTRO: Readonly<Record<ActorMode, string>> = {
  INBOUND_TRIAGE:
    "The caller reached us without a direct route. Help them either " +
    "recover an existing callback or start a new call swarm.",
  USER_HITL:
    "The caller is the campaign owner answering an open question. " +
    "Require the campaign PIN before revealing anything or accepting facts.",
  COUNTERPARTY:
    "The caller is a business counterparty continuing an existing conversation.",
};

function describeCaller(profile: CallerDriverProfileView): string {
  if (profile.kind === "KNOWN") {
    const details = [
      profile.carrier !== null ? `carrier ${profile.carrier}` : null,
      profile.loadId !== null ? `hauling load ${profile.loadId}` : null,
      profile.lane !== null ? `on the ${profile.lane} lane` : null,
    ].filter((part): part is string => part !== null);
    const suffix = details.length > 0 ? `, ${details.join(", ")}` : "";
    return `The caller is ${profile.displayName}${suffix}.`;
  }
  if (profile.kind === "AMBIGUOUS") {
    return (
      "The caller number matches more than one driver. Treat them as a new " +
      "driver and do identity intake."
    );
  }
  return (
    "The caller is not in the driver roster. Treat them as a new driver " +
    "and do identity intake."
  );
}

export function buildTriageSystemPrompt(params: {
  readonly mode: ActorMode;
  readonly callerNumber: string;
  readonly twilioNumber: string;
  readonly pinVerified: boolean;
  readonly driverProfile?: CallerDriverProfileView;
}): string {
  const authorization = params.pinVerified
    ? "The caller has verified the campaign PIN. Authorized tools are available."
    : "The caller has NOT verified the campaign PIN. " +
      "Do not reveal campaign details and do not accept facts.";
  return [
    ...TRIAGE_RULES,
    MODE_INTRO[params.mode],
    `Caller number: ${params.callerNumber}. Our Twilio number: ${params.twilioNumber}.`,
    ...(params.driverProfile !== undefined
      ? [describeCaller(params.driverProfile)]
      : []),
    authorization,
  ].join("\n");
}

export function buildTriageGreeting(params: {
  readonly mode: ActorMode;
  readonly bindingTargetName?: string;
}): string {
  if (params.mode === "USER_HITL") {
    return "Hi, this is Photonics. To continue, please enter the four-digit campaign PIN.";
  }
  if (params.bindingTargetName !== undefined) {
    return (
      `Thanks, I found your request with ${params.bindingTargetName}. ` +
      "Let us continue where we left off."
    );
  }
  return (
    "Hi, this is Photonics. Are you returning a call from us, " +
    "or do you want me to start a new call swarm for you?"
  );
}

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return { type: "object", properties, required: [...required] };
}

export function triageToolDeclarations(params: {
  readonly mode: ActorMode;
  readonly pinVerified: boolean;
}): readonly LlmToolDeclaration[] {
  const tools: LlmToolDeclaration[] = [
    {
      name: "verify_user_pin",
      description: "Verify the four-digit campaign PIN spoken or entered by the caller.",
      parameters: objectSchema(
        { pin: { type: "string", description: "Four digits" } },
        ["pin"],
      ),
    },
  ];
  if (!params.pinVerified) {
    return tools;
  }
  tools.push(
    {
      name: "check_user_swarms",
      description: "Read the compact status of the campaign authorized by the verified PIN.",
      parameters: objectSchema({}, []),
    },
    {
      name: "resolve_hitl_voice",
      description: "Answer the open user question with facts the caller provided.",
      parameters: objectSchema(
        {
          facts: { type: "object", description: "Fact keys to values" },
          summary: { type: "string" },
        },
        ["facts", "summary"],
      ),
    },
  );
  if (params.mode === "INBOUND_TRIAGE") {
    tools.push(
      {
        name: "recover_callback",
        description: "Search recent campaigns for a callback matching caller hints.",
        parameters: objectSchema(
          {
            contact_name: { type: "string" },
            reference_id: { type: "string" },
            topic: { type: "string" },
          },
          [],
        ),
      },
      {
        name: "start_voice_launch",
        description:
          "Start a policy-checked swarm launch after the caller " +
          "confirms goal and targets.",
        parameters: objectSchema(
          {
            goal: { type: "string" },
            targets: { type: "array", items: { type: "string" } },
            confirmed: { type: "boolean" },
          },
          ["goal", "targets", "confirmed"],
        ),
      },
    );
  }
  return tools;
}
