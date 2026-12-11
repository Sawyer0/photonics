export interface TtsSynthesisRequest {
  readonly text: string;
  readonly signal?: AbortSignal;
}

/** Provider-agnostic text-to-speech port yielding mu-law audio chunks. */
export interface TtsGateway {
  synthesize(request: TtsSynthesisRequest): AsyncIterable<Buffer>;
}
