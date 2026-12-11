import { describe, expect, it } from 'vitest';
import {
  MU_LAW_BYTES_PER_20MS,
  MU_LAW_SILENCE_BYTE,
  MuLawFramePacker,
} from '../../src/infra/audio/mu-law-frame-packer.js';

describe('MuLawFramePacker', () => {
  it('returns exactly one frame identical to a full 160-byte input', () => {
    const packer = new MuLawFramePacker();
    const input = Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x42);

    const frames = packer.push(input);

    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual(input);
  });

  it('returns one full frame and keeps a remainder from 100 + 100 bytes', () => {
    const packer = new MuLawFramePacker();
    const first = Buffer.alloc(100, 0xaa);
    const second = Buffer.alloc(100, 0xbb);

    expect(packer.push(first)).toEqual([]);
    const frames = packer.push(second);

    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual(
      Buffer.concat([Buffer.alloc(100, 0xaa), Buffer.alloc(60, 0xbb)]),
    );

    const flushed = packer.flush();
    expect(flushed).toBeDefined();
    expect(flushed).toHaveLength(MU_LAW_BYTES_PER_20MS);
    expect(flushed).toEqual(
      Buffer.concat([Buffer.alloc(40, 0xbb), Buffer.alloc(120, MU_LAW_SILENCE_BYTE)]),
    );
  });

  it('returns undefined from flush when there is no remainder', () => {
    const packer = new MuLawFramePacker();

    packer.push(Buffer.alloc(MU_LAW_BYTES_PER_20MS, 0x10));

    expect(packer.flush()).toBeUndefined();
  });

  it('returns no frames for an empty buffer', () => {
    const packer = new MuLawFramePacker();

    expect(packer.push(Buffer.alloc(0))).toEqual([]);
    expect(packer.flush()).toBeUndefined();
  });

  it('never drops or reorders bytes across many small chunks', () => {
    const packer = new MuLawFramePacker();
    const source = Buffer.alloc(1000);
    for (let index = 0; index < source.length; index += 1) {
      source[index] = index % 256;
    }

    const frames: Buffer[] = [];
    const chunkSizes = [1, 7, 33, 64, 129, 5, 100, 250, 411];
    let offset = 0;
    for (const size of chunkSizes) {
      const chunk = source.subarray(offset, Math.min(offset + size, source.length));
      frames.push(...packer.push(chunk));
      offset += chunk.length;
      if (offset >= source.length) {
        break;
      }
    }

    const fullFrames = Math.floor(source.length / MU_LAW_BYTES_PER_20MS);
    expect(frames).toHaveLength(fullFrames);

    const concatenated = Buffer.concat(frames);
    expect(concatenated).toEqual(
      source.subarray(0, fullFrames * MU_LAW_BYTES_PER_20MS),
    );
  });
});
