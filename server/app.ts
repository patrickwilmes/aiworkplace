import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { HealthResponse } from '../shared/schemas.ts';
import { openDb, schemaVersion, type Db } from './db/index.ts';
import { createRunner, type Runner } from './exec.ts';
import { registerOriginGuard } from './security.ts';
import { EventHub, registerSse } from './sse.ts';

export interface AppOptions {
  port: number;
  dbPath: string;
  webDir?: string;
  runner?: Runner;
  logger?: boolean;
}

export interface AppContext {
  db: Db;
  runner: Runner;
  hub: EventHub;
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false });
  const ctx: AppContext = {
    db: openDb(opts.dbPath),
    runner: opts.runner ?? createRunner(),
    hub: new EventHub(),
  };
  app.decorate('ctx', ctx);
  app.addHook('onClose', async () => ctx.db.sqlite.close());

  registerOriginGuard(app, opts.port);

  app.get('/api/health', async () =>
    HealthResponse.parse({
      status: 'ok',
      version: '0.1.0',
      time: new Date().toISOString(),
      db: { schemaVersion: schemaVersion(ctx.db.sqlite) },
    }),
  );
  registerSse(app, ctx.hub);

  if (opts.webDir && fs.existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
      return reply.sendFile('index.html', path.resolve(opts.webDir!));
    });
  }
  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
}
