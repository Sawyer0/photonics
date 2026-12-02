import type {
  LlmGateway,
  LlmStreamChatRequest,
  LlmStreamChunk,
  LlmStructuredJsonRequest,
} from "../../src/infra/llm/llm-gateway.js";

export class MockLlmGateway implements LlmGateway {
  private readonly structuredResponses: unknown[] = [];
  private readonly streamChunksQueue: string[][] = [];

  public enqueueStructuredResponse(response: unknown): void {
    this.structuredResponses.push(response);
  }

  public enqueueStreamChunks(chunks: readonly string[]): void {
    this.streamChunksQueue.push([...chunks]);
  }

  public async generateStructuredJson<TOutput>(
    request: LlmStructuredJsonRequest<TOutput>,
  ): Promise<TOutput> {
    const next = this.structuredResponses.shift();
    if (next === undefined) {
      throw new Error("MockLlmGateway: no structured response queued");
    }
    return request.schema.parse(next);
  }

  public async *streamChat(request: LlmStreamChatRequest): AsyncIterable<LlmStreamChunk> {
    const chunks = this.streamChunksQueue.shift() ?? ["Mock response."];
    for (const text of chunks) {
      if (request.signal?.aborted) {
        return;
      }
      yield { text, done: false };
    }
    if (!request.signal?.aborted) {
      yield { text: "", done: true };
    }
  }
}
