import { z } from 'zod';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ArchiveBody } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { archiveWorkItem, buildPlan, getArchiveRecord } from '../archive.ts';
import { blockedBody, decideTransition } from '../transitions.ts';
import { getWorkItem } from '../workItems.ts';
import { WorktreeError } from '../worktrees.ts';

export function registerArchiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);
  const notFound = { error: 'not_found', message: 'Work Item not found' };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof WorktreeError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };

  const review = (reply: FastifyReply) => ctx.config.load().sprintReviewEnabled
    ? reply.code(409).send({ error: 'sprint_review_on', message: 'While Sprint Review is on, Work Items are archived by ending the Sprint.' })
    : null;

  // What archiving would do, exactly. Read-only: nothing is touched.
  app.get('/api/work-items/:id/archive-plan', async (req, reply) => {
    if (review(reply)) return reply;
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    if (item.status === 'Archived') return reply.code(409).send({ error: 'already_archived', message: 'This Work Item is already archived.' });
    const move = decideTransition(ctx.db, item.id, item.status, 'Archived', ctx.config.load());
    if (move.outcome === 'blocked') return reply.code(409).send(blockedBody(move));
    return await buildPlan(ctx, item);
  });

  app.post('/api/work-items/:id/archive', async (req, reply) => {
    if (review(reply)) return reply;
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const move = item.status === 'Archived' ? null : decideTransition(ctx.db, item.id, item.status, 'Archived', ctx.config.load());
    if (move?.outcome === 'blocked') return reply.code(409).send(blockedBody(move));
    const parsed = ArchiveBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'confirmation_required', message: `Archiving needs explicit confirmation of the plan. ${z.prettifyError(parsed.error)}` });
    }
    try {
      const record = await archiveWorkItem(ctx, item, parsed.data);
      ctx.hub.publish({ type: 'work-items' });
      return record;
    } catch (e) {
      ctx.hub.publish({ type: 'work-items' }); // a partial run still changed the world
      return fail(reply, e);
    }
  });

  app.get('/api/work-items/:id/archive', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    return getArchiveRecord(ctx, idOf(req)) ?? reply.code(404).send({ error: 'not_archived', message: 'This Work Item has not been archived.' });
  });
}
