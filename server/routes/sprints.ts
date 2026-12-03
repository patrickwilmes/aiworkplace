import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { StartSprintBody } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { activeSprint, endSprint, hasSprints, sprintDashboard, startSprint } from '../sprints.ts';

export function registerSprintRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/sprints/current', async () => ({
    enabled: ctx.config.load().sprintReviewEnabled,
    active: activeSprint(ctx.db),
    hasSprints: hasSprints(ctx.db),
  }));

  app.get('/api/sprints/current/dashboard', async (_req, reply) => {
    const active = activeSprint(ctx.db);
    if (!active) return reply.code(404).send({ error: 'no_active_sprint', message: 'No Sprint is active' });
    return sprintDashboard(ctx.db, active);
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

  app.post('/api/sprints/current/end', async (_req, reply) => {
    const result = endSprint(ctx.db);
    if (!result.ok) return reply.code(result.code).send({ error: result.error, message: result.message });
    ctx.hub.publish({ type: 'sprints' });
    return result.sprint;
  });
}
