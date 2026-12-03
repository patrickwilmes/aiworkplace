import type { FastifyInstance } from 'fastify';
import { GenerateAgendaBody } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { AgendaError, agendaStatus, getAgenda, notGeneratedKeys, retryAgendaItem, startAgenda } from '../dailyAgenda.ts';

export function registerDailyAgendaRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/daily-agenda')) return;
    if (!ctx.config.load().dailyAgendaEnabled) {
      return reply.code(409).send({ error: 'daily_agenda_off', message: 'Switch on the Daily Agenda in Settings first.' });
    }
  });

  app.get('/api/daily-agenda', async () => {
    const agenda = getAgenda(ctx);
    return { enabled: true, agenda, notGenerated: notGeneratedKeys(agenda?.text ?? '') };
  });

  app.post<{ Params: { key: string } }>('/api/daily-agenda/items/:key/retry', async (req, reply) => {
    try {
      await retryAgendaItem(ctx, req.params.key);
      return { ok: true };
    } catch (e) {
      if (e instanceof AgendaError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/daily-agenda/status', async () => agendaStatus(ctx));

  app.post('/api/daily-agenda/generate', async (req, reply) => {
    const body = GenerateAgendaBody.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'invalid_body', message: 'The model name is invalid.' });
    try {
      return reply.code(202).send(await startAgenda(ctx, body.data.model));
    } catch (e) {
      if (e instanceof AgendaError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });
}
