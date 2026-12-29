import OpenAI from 'openai';
import { CallActorToolCallSchema, type CallActorToolCall } from '@swarm-voice/contracts';
import { ExternalGatewayError } from '../errors.js';
import {
  executeWithRetry,
  resolveRetryPolicyOptions,
  type RetryPolicyAdapterConfig,
  type RetryPolicyOptions,
} from '../retry-policy.js';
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

export interface OpenAiSdkToolCallDelta {
  readonly index: number;
  readonly function?: {
    readonly name?: string | undefined;
    readonly arguments?: string | undefined;
  } | undefined;
}

export interface OpenAiSdkStreamChunk {
  readonly choices: ReadonlyArray<{
    readonly delta?: {
      readonly content?: string | null | undefined;
      readonly tool_calls?: ReadonlyArray<OpenAiSdkToolCallDelta> | undefined;
    } | undefined;
  }>;
}

export interface OpenAiToolDefinition {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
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
          readonly tools?: OpenAiToolDefinition[];
          readonly max_completion_tokens?: number;
          readonly stream: true;
        },
        options?: { readonly signal?: AbortSignal },
      ): Promise<AsyncIterable<OpenAiSdkStreamChunk>>;
    };
  };
}

export interface OpenAIProviderConfig extends RetryPolicyAdapterConfig {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly defaultModel?: string;
  readonly defaultMaxOutputTokens?: number;
  readonly sdkClient?: OpenAiSdkClient;
}

const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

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
  private readonly retryPolicy: RetryPolicyOptions;

  public constructor(config: OpenAIProviderConfig) {
    this.defaultModel = config.defaultModel ?? DEFAULT_OPENAI_MODEL;
    this.defaultMaxOutputTokens = config.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    this.retryPolicy = resolveRetryPolicyOptions(config, { timeoutMs: DEFAULT_TIMEOUT_MS });
    this.sdk =
      config.sdkClient ??
      new OpenAI({
        apiKey: config.apiKey,
        maxRetries: 0,
        ...(config.baseUrl !== undefined ? { baseURL: config.baseUrl } : {}),
      });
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
      resolveRetryPolicyOptions(
        {
          ...this.retryPolicy,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
        this.retryPolicy,
      ),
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
      const issueSummary = validated.error.issues
        .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
        .join('; ')
        .slice(0, 200);
      throw new ExternalGatewayError(
        `OpenAI JSON failed schema validation${issueSummary.length > 0 ? `: ${issueSummary}` : ''}`,
        { issues: validated.error.issues },
      );
    }
    return validated.data;
  }

  public async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    const tools: OpenAiToolDefinition[] | undefined =
      request.tools && request.tools.length > 0
        ? request.tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters },
          }))
        : undefined;
    const stream = await executeWithRetry(
      'openai.streamChat',
      async (attemptSignal) => {
        const result = await this.sdk.chat.completions.create(
          {
            model: request.model ?? this.defaultModel,
            messages: formatOpenAiMessages(request.messages),
            ...(tools !== undefined ? { tools } : {}),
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
      resolveRetryPolicyOptions(
        {
          ...this.retryPolicy,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
        this.retryPolicy,
      ),
    );

    const pendingCalls = new Map<number, { name: string; args: string }>();
    for await (const chunk of stream) {
      if (request.signal?.aborted) {
        throw new ExternalGatewayError('OpenAI stream aborted');
      }
      const delta = chunk.choices[0]?.delta;
      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        yield { text: delta.content, done: false };
      }
      for (const tc of delta?.tool_calls ?? []) {
        const entry = pendingCalls.get(tc.index) ?? { name: '', args: '' };
        if (tc.function?.name !== undefined) {
          entry.name += tc.function.name;
        }
        if (tc.function?.arguments !== undefined) {
          entry.args += tc.function.arguments;
        }
        pendingCalls.set(tc.index, entry);
      }
    }
    const toolCalls = parseOpenAiToolCalls(pendingCalls);
    yield { text: '', done: true, ...(toolCalls.length > 0 ? { toolCalls } : {}) };
  }
}

function parseOpenAiToolCalls(
  pendingCalls: ReadonlyMap<number, { readonly name: string; readonly args: string }>,
): CallActorToolCall[] {
  const result: CallActorToolCall[] = [];
  for (const entry of pendingCalls.values()) {
    if (entry.name.length === 0) { continue; }
    let parsedArgs: unknown = {};
    if (entry.args.trim().length > 0) {
      try {
        parsedArgs = JSON.parse(entry.args);
      } catch {
        continue;
      }
    }
    const rawRecord: Record<string, unknown> =
      typeof parsedArgs === 'object' && parsedArgs !== null && !Array.isArray(parsedArgs)
        ? Object.fromEntries(
            Object.entries(parsedArgs).filter(
              ([key, value]) => value !== null || key === 'fact_value',
            ),
          )
        : {};
    const validated = CallActorToolCallSchema.safeParse({ tool: entry.name, ...rawRecord });
    if (validated.success) {
      result.push(validated.data);
    }
  }
  return result;
}
