import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../../infra/clock.js';
import type { DbClient } from '../../infra/db/client.js';
import {
  OWNER_USER_KEY,
  type UserEndpointRepo,
} from '../../infra/db/repositories/user-endpoint.repo.js';
import { PolicyViolationError } from '../../infra/errors.js';
import { requireApiKeyAuth } from '../auth.js';

const UserKeyQuerySchema = z.object({
  user_key: z.string().min(1).default(OWNER_USER_KEY),
});

const SetPrimaryBodySchema = z.object({
  user_key: z.string().min(1).default(OWNER_USER_KEY),
  endpoint_id: z.string().min(1),
});

export interface UserEndpointRoutesOptions {
  readonly swarmApiKey: string;
  readonly db: DbClient;
  readonly clock: Clock;
  readonly userEndpointRepo: UserEndpointRepo;
}

/**
 * Admin surface for the dispatcher dial directory. Listing includes the
 * effective primary flag so a client can set or clear the preference without
 * reading the database directly.
 */
export function registerUserEndpointRoutes(
  app: FastifyInstance,
  options: UserEndpointRoutesOptions,
): void {
  app.get('/v1/user-endpoints', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { user_key } = UserKeyQuerySchema.parse(request.query);
    const { endpoints, primaryEndpointId, preferredEndpointId } =
      await options.db.transaction(async (tx) => {
        const listed = await options.userEndpointRepo.listByUserKey(tx, user_key);
        const primary = await options.userEndpointRepo.findPrimaryByUserKey(tx, user_key);
        const preferred = await options.userEndpointRepo.findPrimaryEndpointId(tx, user_key);
        return {
          endpoints: listed,
          primaryEndpointId: primary?.id ?? null,
          preferredEndpointId: preferred,
        };
      });
    return reply.status(200).send({
      user_key,
      endpoints: endpoints.map((endpoint) => ({
        id: endpoint.id,
        kind: endpoint.kind,
        address: endpoint.address,
        created_at: endpoint.created_at,
        is_primary: endpoint.id === primaryEndpointId,
        is_preferred: endpoint.id === preferredEndpointId,
      })),
    });
  });

  app.post('/v1/user-endpoints/primary', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const body = SetPrimaryBodySchema.parse(request.body);
    const selected = await options.db.transaction((tx) =>
      options.userEndpointRepo.setPrimaryEndpoint(tx, {
        userKey: body.user_key,
        endpointId: body.endpoint_id,
        nowIso: options.clock.now().toISOString(),
      }),
    );
    if (!selected) {
      throw new PolicyViolationError(
        'Endpoint does not belong to the requested user',
        { user_key: body.user_key, endpoint_id: body.endpoint_id },
      );
    }
    return reply.status(200).send({
      user_key: body.user_key,
      primary_endpoint_id: body.endpoint_id,
    });
  });

  app.delete('/v1/user-endpoints/primary', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { user_key } = UserKeyQuerySchema.parse(request.query);
    await options.db.transaction((tx) =>
      options.userEndpointRepo.clearPrimaryEndpoint(tx, user_key),
    );
    return reply.status(200).send({ user_key, cleared: true });
  });
}
