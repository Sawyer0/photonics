import { afterEach, describe, expect, it } from 'vitest';
import { setupServer } from '../harness/http-api-test-harness.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length > 0) { const c = closers.pop(); if (c) await c(); } });

describe('desk auth', () => {
  it('requires API key by default when desk auth is not disabled', async () => {
    const server = await setupServer({ env: { DESK_API_AUTH_DISABLED: 'false' } });
    closers.push(server.close);

    const res = await server.app.inject({ method: 'GET', url: '/v1/desk/queue' });
    expect(res.statusCode).toBe(401);
  });

  it('allows desk requests when valid API key is provided', async () => {
    const server = await setupServer({ env: { DESK_API_AUTH_DISABLED: 'false' } });
    closers.push(server.close);

    const res = await server.app.inject({
      method: 'GET',
      url: '/v1/desk/queue',
      headers: { authorization: 'Bearer test-swarm-api-key-12345' },
    });
    expect(res.statusCode).toBe(200);
  });
});
