import { z } from 'zod';
import { LockConflictError, PolicyBlockedError, SwarmApiError } from './errors.js';

export interface HttpClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchFn?: typeof fetch;
}

const NestedErrorSchema = z
  .object({
    code: z.string().optional(),
    message: z.string().optional(),
    details: z.unknown().optional(),
  })
  .passthrough();

const ErrorBodySchema = z
  .object({
    error: z.union([z.string(), NestedErrorSchema]).optional(),
    code: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough();

/** Shared authenticated JSON transport for the SDK clients. */
export class HttpClient {
  protected readonly baseUrl: string;
  protected readonly apiKey: string;
  protected readonly fetchFn: typeof fetch;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  protected async requestJson(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (this.apiKey.length > 0) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchFn(`${this.baseUrl}${path}`, init);
    if (!response.ok) {
      await this.throwMappedError(response);
    }
    const text = await response.text();
    if (text.length === 0) {
      return undefined;
    }
    return z.unknown().parse(JSON.parse(text));
  }

  private async throwMappedError(response: Response): Promise<never> {
    let rawBody: unknown;
    try {
      rawBody = await response.json();
    } catch {
      rawBody = undefined;
    }

    const parsed = ErrorBodySchema.safeParse(rawBody);
    const nestedError =
      parsed.success && typeof parsed.data.error === 'object'
        ? parsed.data.error
        : undefined;
    const flatError =
      parsed.success && typeof parsed.data.error === 'string'
        ? parsed.data.error
        : undefined;
    const code = parsed.success
      ? (nestedError?.code ?? parsed.data.code ?? 'API_ERROR')
      : 'API_ERROR';
    const message = parsed.success
      ? (nestedError?.message ??
        parsed.data.message ??
        flatError ??
        `HTTP ${response.status}`)
      : `HTTP ${response.status}`;

    if (response.status === 409 || code === 'LOCK_CONFLICT') {
      throw new LockConflictError(message, rawBody);
    }
    if (
      response.status === 422 ||
      code === 'POLICY_BLOCKED' ||
      code === 'POLICY_VIOLATION'
    ) {
      throw new PolicyBlockedError(message, response.status, rawBody);
    }
    throw new SwarmApiError(message, response.status, code, rawBody);
  }
}
