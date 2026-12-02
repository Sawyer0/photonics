export class SwarmApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = 'SwarmApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class PolicyBlockedError extends SwarmApiError {
  constructor(message: string, statusCode = 422, details?: unknown) {
    super(message, statusCode, 'POLICY_BLOCKED', details);
    this.name = 'PolicyBlockedError';
  }
}

export class LockConflictError extends SwarmApiError {
  constructor(message: string, details?: unknown) {
    super(message, 409, 'LOCK_CONFLICT', details);
    this.name = 'LockConflictError';
  }
}
