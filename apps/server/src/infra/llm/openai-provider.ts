import OpenAI from 'openai';
import { ExternalGatewayError } from '../errors.js';
import { executeWithRetry, type SleepFn } from '../retry-policy.js';
import type {
  LlmChatMessage,
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
  LlmStructuredJsonRequest,
} from './llm-gateway.js';

export interface OpenAiChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface OpenAiSdkCompletionResponse {
  readonly choices: ReadonlyArray<{
    readonly message?: { readonly content?: string | null | undefined } | undefined;
  }>;
}

export interface OpenAiSdkStreamChunk {
  readonly choices: ReadonlyArray<{
    readonly delta?: { readonly content?: string | null | undefined } | undefined;
  }>;
}

export interface OpenAiSdkClient {
  chat: {
    completions: {
      create(
        body: {
          readonly model: string;
          readonly messages: OpenAiChatMessage[];
          readonly response_format?: { readonly type: 'json_object' };
          readonly max_completion_tokens?: number;
          readonly stream?: false;
        },
        options?: { readonly signal?: AbortSignal },
      ): Promise<OpenAiSdkCompletionResponse>;
      create(
        body: {
          readonly model: string;
          readonly messages: OpenAiChatMessage[];
          readonly max_completion_tokens?: number;
          readonly stream: true;
        },
        options?: { readonly signal?: AbortSignal },
      ): Promise<AsyncIterable<OpenAiSdkStreamChunk>>;
    };
  };
}

export interface OpenAIProviderConfig {
  readonly apiKey: string;
  readonly defaultModel?: string;
  readonly defaultMaxOutputTokens?: number;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly sdkClient?: OpenAiSdkClient;
  readonly sleep?: SleepFn;
  readonly random?: () => number;
}

const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 200;
const DEFAULT_MAX_DELAY_MS = 2_000;

function formatOpenAiMessages(messages: readonly LlmChatMessage[]): OpenAiChatMessage[] {
  return messages.map((msg) => ({
    role: msg.role === 'tool' ? 'assistant' : msg.role,
    content: msg.content,
  }));
}

function isAsyncIterable<T>(value: unknown): value is AsyncIterable<T> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

export class OpenAIProvider implements LlmGateway {
  private readonly sdk: OpenAiSdkClient;
  private readonly defaultModel: string;
  private readonly defaultMaxOutputTokens: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly sleep: SleepFn | undefined;
  private readonly random: (() => number) | undefined;

  public constructor(config: OpenAIProviderConfig) {
    this.defaultModel = config.defaultModel ?? DEFAULT_OPENAI_MODEL;
    this.defaultMaxOutputTokens = config.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs = config.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = config.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.sleep = config.sleep;
    this.random = config.random;
    this.sdk = config.sdkClient ?? new OpenAI({ apiKey: config.apiKey, maxRetries: 0 });
  }

  public async generateStructuredJson<TOutput>(
    request: LlmStructuredJsonRequest<TOutput>,
  ): Promise<TOutput> {
    const rawText = await executeWithRetry(
      'openai.generateStructuredJson',
      async (attemptSignal) => {
        const result = await this.sdk.chat.completions.create(
          {
            model: request.model ?? this.defaultModel,
            messages: [
              { role: 'system', content: request.systemPrompt },
              { role: 'user', content: request.userPrompt },
            ],
            response_format: { type: 'json_object' },
            max_completion_tokens: request.maxOutputTokens ?? this.defaultMaxOutputTokens,
          },
          { signal: attemptSignal },
        );
        if (isAsyncIterable<OpenAiSdkStreamChunk>(result)) {
          throw new ExternalGatewayError('OpenAI returned stream for non-streaming request');
        }
        const content = result.choices[0]?.message?.content;
        if (typeof content !== 'string' || content.trim() === '') {
          throw new ExternalGatewayError('OpenAI returned empty structured JSON response');
        }
        return content;
      },
      {
        maxAttempts: this.maxAttempts,
        baseDelayMs: this.baseDelayMs,
        maxDelayMs: this.maxDelayMs,
        timeoutMs: request.timeoutMs ?? this.timeoutMs,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
        ...(this.random !== undefined ? { random: this.random } : {}),
      },
    );

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error: unknown) {
      throw new ExternalGatewayError(
        'OpenAI returned invalid JSON',
        { rawLength: rawText.length },
        error,
      );
    }

    const validated = request.schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new ExternalGatewayError('OpenAI JSON failed schema validation', {
        issues: validated.error.issues,
      });
    }
    return validated.data;
  }

  public async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    const stream = await executeWithRetry(
      'openai.streamChat',
      async (attemptSignal) => {
        const result = await this.sdk.chat.completions.create(
          {
            model: request.model ?? this.defaultModel,
            messages: formatOpenAiMessages(request.messages),
            max_completion_tokens: request.maxOutputTokens ?? this.defaultMaxOutputTokens,
            stream: true,
          },
          { signal: attemptSignal },
        );
        if (!isAsyncIterable<OpenAiSdkStreamChunk>(result)) {
          throw new ExternalGatewayError('OpenAI did not return a stream');
        }
        return result;
      },
      {
        maxAttempts: this.maxAttempts,
        baseDelayMs: this.baseDelayMs,
        maxDelayMs: this.maxDelayMs,
        timeoutMs: request.timeoutMs ?? this.timeoutMs,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(this.sleep !== undefined ? { sleep: this.sleep } : {}),
        ...(this.random !== undefined ? { random: this.random } : {}),
      },
    );

    for await (const chunk of stream) {
      if (request.signal?.aborted) {
        throw new ExternalGatewayError('OpenAI stream aborted');
      }
      const delta = chunk.choices[0]?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        yield { text: delta, done: false };
      }
    }
    yield { text: '', done: true };
  }
}
