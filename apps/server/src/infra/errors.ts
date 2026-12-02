export type SwarmErrorCode =
  | "POLICY_VIOLATION"
  | "LOCK_CONFLICT"
  | "STALE_BLACKBOARD"
  | "CAMPAIGN_NOT_FOUND"
  | "INVALID_TRANSITION"
  | "AUTH_ERROR"
  | "EXTERNAL_GATEWAY"
  | "CONFIG_ERROR";

export interface SwarmErrorOptions {
  readonly code: SwarmErrorCode;
  readonly statusCode: number;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export class SwarmEngineError extends Error {
  public readonly code: SwarmErrorCode;
  public readonly statusCode: number;
  public readonly details: Readonly<Record<string, unknown>> | undefined;

  public constructor(options: SwarmErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.details = options.details;
  }
}

export class PolicyViolationError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "POLICY_VIOLATION",
      statusCode: 400,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class LockConflictError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "LOCK_CONFLICT",
      statusCode: 409,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class StaleBlackboardError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "STALE_BLACKBOARD",
      statusCode: 409,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class CampaignNotFoundError extends SwarmEngineError {
  public constructor(campaignId: string) {
    super({
      code: "CAMPAIGN_NOT_FOUND",
      statusCode: 404,
      message: `Campaign not found: ${campaignId}`,
      details: { campaign_id: campaignId },
    });
  }
}

export class InvalidTransitionError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "INVALID_TRANSITION",
      statusCode: 409,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class AuthError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "AUTH_ERROR",
      statusCode: 401,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ExternalGatewayError extends SwarmEngineError {
  public constructor(
    message: string,
    details?: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super({
      code: "EXTERNAL_GATEWAY",
      statusCode: 502,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(cause !== undefined ? { cause } : {}),
    });
  }
}

export class ConfigError extends SwarmEngineError {
  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super({
      code: "CONFIG_ERROR",
      statusCode: 500,
      message,
      ...(details !== undefined ? { details } : {}),
    });
  }
}
