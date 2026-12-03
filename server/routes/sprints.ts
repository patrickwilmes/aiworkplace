import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { EndSprintBody, StartSprintBody } from '../../shared/schemas.ts';
import { generateDescription } from '../descriptions.ts';
import { getWorkItem } from '../workItems.ts';
import type { AppContext } from '../app.ts';
import { dashboard } from '../snapshots.ts';
import { buildEndPlan, endSprintAndArchive } from '../sprintEnd.ts';
import { activeSprint, addExplicitMember, explicitMemberIds, removeExplicitMember, hasSprints, sprintDashboard, startSprint } from '../sprints.ts';

export function registerSprintRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/sprints/current', async () => ({
    enabled: ctx.config.load().sprintReviewEnabled,
    active: activeSprint(ctx.db),
    hasSprints: hasSprints(ctx.db),
  }));

  app.get<{ Querystring: { sprint?: string } }>('/api/dashboard', async (req, reply) => {
    const result = await dashboard(ctx, req.query.sprint);
    if ('notFound' in result) return reply.code(404).send({ error: 'not_found', message: 'No such Snapshot' });
    return result;
  });

  app.get('/api/sprints/current/dashboard', async (_req, reply) => {
    const active = activeSprint(ctx.db);
    if (!active) return reply.code(404).send({ error: 'no_active_sprint', message: 'No Sprint is active' });
    return sprintDashboard(ctx, active);
  });

  app.get('/api/sprints/current/members', async () => {
    const active = activeSprint(ctx.db);
    return { workItemIds: active ? explicitMemberIds(ctx.db, active.id) : [] };
  });

  app.put<{ Params: { id: string } }>('/api/sprints/current/members/:id', async (req, reply) => {
    const result = addExplicitMember(ctx.db, Number(req.params.id));
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>('/api/sprints/current/members/:id', async (req, reply) => {
    const result = removeExplicitMember(ctx.db, Number(req.params.id));
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/work-items/:id/description', async (req, reply) => {
    const id = Number(req.params.id);
    if (!getWorkItem(ctx.db, id)) return reply.code(404).send({ error: 'not_found', message: 'Work Item not found' });
    const active = activeSprint(ctx.db);
    if (!active) return reply.code(409).send({ error: 'no_active_sprint', message: 'No Sprint is active' });
    return generateDescription(ctx, id, active);
  });

  app.post('/api/sprints', async (req, reply) => {
    const parsed = StartSprintBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_sprint', message: z.prettifyError(parsed.error) });
    if (!ctx.config.load().sprintReviewEnabled) {
      return reply.code(409).send({ error: 'sprint_review_off', message: 'Switch on Sprint Review in Settings first.' });
    }
    const result = startSprint(ctx.db, parsed.data.name);
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'sprints' });
    return reply.code(201).send(result.sprint);
  });

  app.get('/api/sprints/current/end-plan', async (_req, reply) => {
    if (!activeSprint(ctx.db)) return reply.code(404).send({ error: 'no_active_sprint', message: 'No Sprint is active' });
    return buildEndPlan(ctx);
  });

  app.post('/api/sprints/current/end', async (req, reply) => {
    const parsed = EndSprintBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'confirmation_required', message: `Ending a Sprint needs explicit confirmation of the plan. ${z.prettifyError(parsed.error)}` });
    }
    const result = await endSprintAndArchive(ctx, parsed.data);
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'sprints' });
    return result.sprint;
  });
}
