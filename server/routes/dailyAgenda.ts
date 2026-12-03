import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.ts';

export function registerDailyAgendaRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/daily-agenda')) return;
    if (!ctx.config.load().dailyAgendaEnabled) {
      return reply.code(409).send({ error: 'daily_agenda_off', message: 'Switch on the Daily Agenda in Settings first.' });
    }
  });

  app.get('/api/daily-agenda', async () => ({ enabled: true }));
}
