import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('defaults SEED_DESK_ON_BOOT to false', () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
    });
    expect(config.SEED_DESK_ON_BOOT).toBe(false);
  });

  it('parses SEED_DESK_ON_BOOT=true', () => {
    const config = loadConfig({
      SWARM_API_KEY: 'test-key',
      SEED_DESK_ON_BOOT: 'true',
    });
    expect(config.SEED_DESK_ON_BOOT).toBe(true);
  });
});
