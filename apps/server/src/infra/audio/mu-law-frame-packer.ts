/** 20 ms of 8 kHz mono mu-law audio is exactly 160 bytes. */
export const MU_LAW_BYTES_PER_20MS = 160;

/** mu-law encoding of silence, used to pad the final partial frame. */
export const MU_LAW_SILENCE_BYTE = 0xff;

/**
 * Re-chunks arbitrary mu-law byte streams into fixed 20 ms frames so every
 * outbound media message carries exactly one playable frame.
 */
export class MuLawFramePacker {
  private remainder: Buffer = Buffer.alloc(0);

  public push(chunk: Buffer): readonly Buffer[] {
    const combined = this.remainder.length === 0 ? chunk : Buffer.concat([this.remainder, chunk]);
    const frames: Buffer[] = [];
    let offset = 0;
    while (combined.length - offset >= MU_LAW_BYTES_PER_20MS) {
      frames.push(combined.subarray(offset, offset + MU_LAW_BYTES_PER_20MS));
      offset += MU_LAW_BYTES_PER_20MS;
    }
    this.remainder = combined.subarray(offset);
    return frames;
  }

  /** Pads and returns the trailing partial frame, if any, then resets. */
  public flush(): Buffer | undefined {
    if (this.remainder.length === 0) {
      return undefined;
    }
    const padded = Buffer.concat([
      this.remainder,
      Buffer.alloc(MU_LAW_BYTES_PER_20MS - this.remainder.length, MU_LAW_SILENCE_BYTE),
    ]);
    this.remainder = Buffer.alloc(0);
    return padded;
  }
}
