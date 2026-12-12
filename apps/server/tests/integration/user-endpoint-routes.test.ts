import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_API_KEY,
  seedOwnerEndpoint,
  setupServer,
} from '../harness/http-api-test-harness.js';

interface ListedEndpoint {
  readonly id: string;
  readonly kind: 'phone' | 'sip';
  readonly address: string;
  readonly is_primary: boolean;
  readonly is_preferred: boolean;
}

interface ListResponse {
  readonly user_key: string;
  readonly endpoints: readonly ListedEndpoint[];
}

describe('user endpoint admin routes', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  it('lists, sets, and clears the primary dispatcher endpoint', async () => {
    const server = await setupServer();
    cleanups.push(server.close);
    const { app, harness } = server;
    const authHeaders = { authorization: `Bearer ${TEST_API_KEY}` };
    await seedOwnerEndpoint(harness.db, '+15559998888');
    await seedOwnerEndpoint(harness.db, 'sip:dispatcher@pbx.example.com');

    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/v1/user-endpoints',
    });
    expect(unauthenticated.statusCode).toBe(401);

    const list = async (): Promise<ListResponse> => {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/user-endpoints',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      return response.json<ListResponse>();
    };

    const initial = await list();
    expect(initial.user_key).toBe('owner');
    expect(initial.endpoints).toHaveLength(2);
    const initialPhone = initial.endpoints.find((endpoint) => endpoint.kind === 'phone');
    const initialSip = initial.endpoints.find((endpoint) => endpoint.kind === 'sip');
    expect(initialPhone?.is_primary).toBe(true);
    expect(initialPhone?.is_preferred).toBe(false);
    expect(initialSip?.is_primary).toBe(false);
    if (initialSip === undefined) {
      throw new Error('expected a seeded SIP endpoint');
    }

    const selected = await app.inject({
      method: 'POST',
      url: '/v1/user-endpoints/primary',
      headers: authHeaders,
      payload: { endpoint_id: initialSip.id },
    });
    expect(selected.statusCode).toBe(200);

    const preferred = await list();
    expect(preferred.endpoints.find((endpoint) => endpoint.kind === 'sip')?.is_primary)
      .toBe(true);
    expect(preferred.endpoints.find((endpoint) => endpoint.kind === 'sip')?.is_preferred)
      .toBe(true);
    expect(preferred.endpoints.find((endpoint) => endpoint.kind === 'phone')?.is_primary)
      .toBe(false);

    const rejected = await app.inject({
      method: 'POST',
      url: '/v1/user-endpoints/primary',
      headers: authHeaders,
      payload: { endpoint_id: 'ue_missing' },
    });
    expect(rejected.statusCode).toBe(400);

    const cleared = await app.inject({
      method: 'DELETE',
      url: '/v1/user-endpoints/primary',
      headers: authHeaders,
    });
    expect(cleared.statusCode).toBe(200);

    const restored = await list();
    expect(restored.endpoints.find((endpoint) => endpoint.kind === 'phone')?.is_primary)
      .toBe(true);
  });
});
