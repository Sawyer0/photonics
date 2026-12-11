export interface SttTranscript {
  readonly text: string;
  readonly isFinal: boolean;
  readonly speechFinal: boolean;
}

export interface SttStreamListeners {
  readonly onTranscript: (transcript: SttTranscript) => void;
  readonly onError: (error: Error) => void;
}

/** A live speech-to-text stream fed with raw mu-law audio frames. */
export interface SttStream {
  sendAudio(muLawFrame: Buffer): void;
  close(): Promise<void>;
}

/** Provider-agnostic speech-to-text port, injected like `LlmGateway`. */
export interface SttGateway {
  openStream(listeners: SttStreamListeners): Promise<SttStream>;
}
