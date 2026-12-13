import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PostDeskMessageRequestSchema } from '@swarm-voice/contracts';
import type { DeskThreadService } from '../../modules/dispatcher-desk/desk-thread.service.js';
import { requireApiKeyAuth } from '../auth.js';

const QueueItemParamsSchema = z.object({
  itemId: z.string().min(1),
});

export interface DeskRoutesOptions {
  readonly swarmApiKey: string;
  readonly threadService: DeskThreadService;
}

/**
 * Desk surface for the operator. Every route is API-key guarded and every
 * body is parsed by a shared contract schema before it reaches the service.
 */
export function registerDeskRoutes(
  app: FastifyInstance,
  options: DeskRoutesOptions,
): void {
  app.get('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const messages = await options.threadService.listThread(itemId);
    return reply.status(200).send({ item_id: itemId, messages });
  });

  app.post('/v1/desk/queue/:itemId/thread', async (request, reply) => {
    requireApiKeyAuth(request.headers.authorization, options.swarmApiKey);
    const { itemId } = QueueItemParamsSchema.parse(request.params);
    const body = PostDeskMessageRequestSchema.parse(request.body);
    const message =
      body.author === 'AGENT'
        ? await options.threadService.postAgentContext(itemId, body.body)
        : await options.threadService.postDispatcherReply(itemId, body.body);
    return reply.status(201).send(message);
  });
}
