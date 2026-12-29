import { ExternalGatewayError } from './errors.js';

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface RetryPolicyOptions {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly sleep?: SleepFn;
  readonly random?: () => number;
  readonly isRetryable?: (error: unknown) => boolean;
}

export interface RetryPolicyConfig {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly sleep?: SleepFn;
  readonly random?: () => number;
  readonly isRetryable?: (error: unknown) => boolean;
}

export type RetryPolicyAdapterConfig = Omit<RetryPolicyConfig, 'signal' | 'isRetryable'>;

export interface RetryPolicyDefaults {
  readonly timeoutMs: number;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 200;
const DEFAULT_MAX_DELAY_MS = 2_000;

export function resolveRetryPolicyOptions(
  config: RetryPolicyConfig,
  defaults: RetryPolicyDefaults,
): RetryPolicyOptions {
  return {
    maxAttempts: config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    baseDelayMs: config.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
    maxDelayMs: config.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
    timeoutMs: config.timeoutMs ?? defaults.timeoutMs,
    ...(config.signal !== undefined ? { signal: config.signal } : {}),
    ...(config.sleep !== undefined ? { sleep: config.sleep } : {}),
    ...(config.random !== undefined ? { random: config.random } : {}),
    ...(config.isRetryable !== undefined ? { isRetryable: config.isRetryable } : {}),
  };
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new ExternalGatewayError('Operation aborted'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ExternalGatewayError('Operation aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isTransientHttpError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const rawStatus = Reflect.get(error, 'status');
  const rawStatusCode = Reflect.get(error, 'statusCode');
  const status = typeof rawStatus === 'number'
    ? rawStatus
    : typeof rawStatusCode === 'number'
      ? rawStatusCode
      : undefined;
  if (status !== undefined) {
    return status === 429 || (status >= 500 && status <= 599);
  }
  const code = Reflect.get(error, 'code');
  return code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ECONNREFUSED';
}

function linkAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): { readonly controller: AbortController; readonly cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new ExternalGatewayError(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const cleanup = (): void => {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };
  return { controller, cleanup };
}

export async function executeWithRetry<T>(
  operationName: string,
  fn: (attemptSignal: AbortSignal) => Promise<T>,
  options: RetryPolicyOptions,
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const isRetryable = options.isRetryable ?? isTransientHttpError;

  let lastError: unknown;
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw new ExternalGatewayError(`${operationName} aborted`, { attempt });
    }
    const { controller, cleanup } = linkAbortSignals(options.signal, options.timeoutMs);
    try {
      return await fn(controller.signal);
    } catch (error: unknown) {
      lastError = error;
      const canRetry = attempt < options.maxAttempts
        && !options.signal?.aborted
        && isRetryable(error);
      if (!canRetry) {
        if (error instanceof ExternalGatewayError) {
          throw error;
        }
        const detail = error instanceof Error && error.message.trim().length > 0
          ? `: ${error.message.trim().slice(0, 200)}`
          : '';
        throw new ExternalGatewayError(
          `${operationName} failed after ${attempt} attempt(s)${detail}`,
          { operation: operationName, attempt },
          error,
        );
      }
      const expDelay = Math.min(
        options.maxDelayMs,
        options.baseDelayMs * 2 ** (attempt - 1),
      );
      const jitteredDelayMs = Math.floor(random() * expDelay);
      await sleep(jitteredDelayMs, options.signal);
    } finally {
      cleanup();
    }
  }

  throw new ExternalGatewayError(
    `${operationName} exhausted retries`,
    { operation: operationName },
    lastError,
  );
}
