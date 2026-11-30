import path from 'node:path';
import { buildApp } from './app.ts';
import { defaultDbPath } from './db/index.ts';

const port = Number(process.env.PORT ?? 3000);
const production = process.env.NODE_ENV === 'production';

const app = await buildApp({
  port,
  dbPath: process.env.AIWORKPLACE_DB ?? defaultDbPath(),
  webDir: production ? path.join(import.meta.dirname, '..', 'dist', 'web') : undefined,
  logger: true,
});

// Loopback only: this app has no auth and must never be reachable from the network.
await app.listen({ host: '127.0.0.1', port });
