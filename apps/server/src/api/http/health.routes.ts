import type { FastifyInstance } from 'fastify';
import type { DbClient } from '../../infra/db/client.js';

export interface HealthRoutesOptions {
  readonly db: DbClient;
}

export function registerHealthRoutes(
  app: FastifyInstance,
  options: HealthRoutesOptions,
): void {
  app.get('/healthz', async (_request, reply) => {
    return reply.status(200).send({ ok: true });
  });

  app.get('/readyz', async (_request, reply) => {
    try {
      await options.db.query('SELECT 1');
      return reply.status(200).send({ ok: true });
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });
}
