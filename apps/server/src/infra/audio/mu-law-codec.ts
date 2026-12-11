const MU_LAW_BIAS = 0x84;

/** Decodes one 8-bit mu-law sample into a signed 16-bit PCM sample. */
export function decodeMuLawSample(byte: number): number {
  const encoded = ~byte & 0xff;
  const sign = encoded & 0x80;
  const exponent = (encoded >> 4) & 0x07;
  const mantissa = encoded & 0x0f;
  const magnitude = (((mantissa << 3) + MU_LAW_BIAS) << exponent) - MU_LAW_BIAS;
  return sign !== 0 ? -magnitude : magnitude;
}

/** Decodes a mu-law frame (8 kHz mono) into 16-bit PCM samples. */
export function decodeMuLawFrame(frame: Buffer): Int16Array {
  const samples = new Int16Array(frame.length);
  for (let index = 0; index < frame.length; index += 1) {
    samples[index] = decodeMuLawSample(frame[index] ?? 0);
  }
  return samples;
}

/** Root-mean-square energy of a PCM frame, used by the energy VAD. */
export function frameRmsEnergy(samples: Int16Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (const sample of samples) {
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples.length);
}
