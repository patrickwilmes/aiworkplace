import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { FeedbackBody, FeedbackStatus, FeedbackTokenBody } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { createFeedbackIssue, FeedbackError, githubRepoFromRemote } from '../feedback.ts';
import { FEEDBACK_TOKEN } from '../secrets.ts';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function registerFeedbackRoutes(app: FastifyInstance, ctx: AppContext, settingsResponse: () => Promise<unknown>): void {
  app.put('/api/settings/feedback-token', async (req, reply) => {
    const parsed = FeedbackTokenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_token', message: 'A token is required' });
    try {
      await ctx.secrets.set(FEEDBACK_TOKEN, parsed.data.token);
    } catch (e) {
      return reply.code(500).send({ error: 'keychain_error', message: e instanceof Error ? e.message : 'Keychain error' });
    }
    ctx.hub.publish({ type: 'settings' });
    return settingsResponse();
  });
  app.delete('/api/settings/feedback-token', async () => {
    await ctx.secrets.delete(FEEDBACK_TOKEN);
    ctx.hub.publish({ type: 'settings' });
    return settingsResponse();
  });

  app.get('/api/feedback/status', async () => FeedbackStatus.parse({ configured: await ctx.secrets.has(FEEDBACK_TOKEN) }));

  app.post('/api/feedback', async (req, reply) => {
    if (!LOOPBACK.has(req.ip)) return reply.code(403).send({ error: 'forbidden', message: 'Feedback is only accepted from this machine' });
    const parsed = FeedbackBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_feedback', message: z.prettifyError(parsed.error) });
    const token = await ctx.secrets.get(FEEDBACK_TOKEN);
    if (!token) return reply.code(400).send({ error: 'token_missing', message: 'Set a feedback token in Settings first' });

    const remote = await ctx.runner.run('git', ['remote', 'get-url', 'origin'], { cwd: ctx.appRoot, timeoutMs: 10_000 }).catch(() => null);
    const repo = remote?.exitCode === 0 ? githubRepoFromRemote(remote.stdout) : null;
    if (!repo) return reply.code(502).send({ error: 'repo_unknown', message: "Could not work out this app's GitHub repository from its origin remote" });

    try {
      return await createFeedbackIssue({ token, repo }, parsed.data, ctx.feedbackFetch);
    } catch (e) {
      if (!(e instanceof FeedbackError)) throw e;
      return reply.code(e.kind === 'token_rejected' ? 401 : 502).send({ error: e.kind, message: e.message });
    }
  });
}
