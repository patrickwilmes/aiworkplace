import { z } from 'zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { AddQueueItemBody, CreateQueueBody } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { addToQueue, createQueue, deferQueueItem, listQueues, queueView, removeFromQueue } from '../queues.ts';

export function registerQueueRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/queues', async (req) =>
    listQueues(ctx.db, (req.query as { state?: string }).state === 'finished' ? 'finished' : 'active'));

  app.get('/api/queues/:id', async (req, reply) => {
    const q = queueView(ctx.db, Number((req.params as { id: string }).id));
    return q ?? reply.code(404).send({ error: 'not_found', message: 'Queue not found' });
  });

  app.post('/api/queues', async (req, reply) => {
    const parsed = CreateQueueBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_queue', message: z.prettifyError(parsed.error) });
    const result = createQueue(ctx.db, parsed.data.name, parsed.data.entries);
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(result);
  });

  app.post('/api/queues/:id/items', async (req, reply) => {
    const parsed = AddQueueItemBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_queue_item', message: z.prettifyError(parsed.error) });
    const result = addToQueue(ctx.db, Number((req.params as { id: string }).id), parsed.data);
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'work-items' });
    ctx.hub.publish({ type: 'inbox' });
    return reply.code(201).send(result.queue);
  });

  const editRoute = (fn: typeof deferQueueItem) => async (req: { params: unknown }, reply: FastifyReply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const result = fn(ctx.db, Number(id), Number(itemId));
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'work-items' });
    return result.queue;
  };
  app.post('/api/queues/:id/items/:itemId/defer', editRoute(deferQueueItem));
  app.delete('/api/queues/:id/items/:itemId', editRoute(removeFromQueue));
}
