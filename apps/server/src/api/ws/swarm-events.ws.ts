import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CoordinatorEvent } from '@swarm-voice/contracts';
import type { EventBus } from '../../modules/coordinator/event-bus.js';
import { verifyBearerApiKey, type WsTicketStore } from '../auth.js';

const SwarmWsParamsSchema = z.object({
  id: z.string().min(1),
});

const SwarmWsQuerySchema = z.object({
  ticket: z.string().min(1).optional(),
  after_seq: z.coerce.number().int().min(0).optional(),
});

function verifySubprotocolKey(
  protocolHeader: string | string[] | undefined,
  expectedApiKey: string,
): boolean {
  if (!protocolHeader || expectedApiKey.length === 0) {
    return false;
  }
  const raw = Array.isArray(protocolHeader) ? protocolHeader.join(',') : protocolHeader;
  const parts = raw.split(',').map((s) => s.trim());
  const expectedBuf = Buffer.from(expectedApiKey, 'utf8');
  for (const part of parts) {
    const candidate = part.startsWith('bearer.') ? part.slice('bearer.'.length) : part;
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}

export interface SwarmEventsWsOptions {
  readonly swarmApiKey: string;
  readonly wsTicketStore: WsTicketStore;
  readonly eventBus: EventBus;
  readonly replayEvents?: (
    campaignId: string,
    afterSeq: number,
  ) => Promise<readonly CoordinatorEvent[]>;
}

export function registerSwarmEventsWs(
  app: FastifyInstance,
  options: SwarmEventsWsOptions,
): void {
  app.get('/v1/swarms/:id/events', { websocket: true }, (socket, request) => {
    const paramsParsed = SwarmWsParamsSchema.safeParse(request.params);
    if (!paramsParsed.success) {
      socket.close(4400, 'Invalid campaign id');
      return;
    }
    const campaignId = paramsParsed.data.id;
    const queryParsed = SwarmWsQuerySchema.safeParse(request.query);
    const ticket = queryParsed.success ? queryParsed.data.ticket : undefined;

    const authorized =
      (ticket !== undefined && options.wsTicketStore.redeem(ticket, campaignId)) ||
      verifyBearerApiKey(request.headers.authorization, options.swarmApiKey) ||
      verifySubprotocolKey(request.headers['sec-websocket-protocol'], options.swarmApiKey);

    if (!authorized) {
      socket.close(4401, 'Unauthorized');
      return;
    }

    const afterSeq = queryParsed.success ? queryParsed.data.after_seq : undefined;
    const unsubscribe = options.eventBus.subscribe(campaignId, (event) => {
      if (socket.readyState === 1) {
        socket.send(JSON.stringify(event));
      }
    });

    if (afterSeq !== undefined && options.replayEvents !== undefined) {
      void options.replayEvents(campaignId, afterSeq).then((replayed) => {
        if (socket.readyState !== 1) {
          return;
        }
        for (const event of replayed) {
          socket.send(JSON.stringify(event));
        }
      });
    }

    socket.on('close', () => {
      unsubscribe();
    });
  });
}
