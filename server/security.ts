import type { FastifyInstance } from 'fastify';

/** Hostnames that count as "this machine". */
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

export function allowedHosts(port: number): Set<string> {
  return new Set(LOCAL_HOSTS.map((h) => `${h}:${port}`));
}

/**
 * Rejects requests whose Host (DNS rebinding) or Origin (cross-site
 * requests from a browser) is not the app's own.
 */
export function registerOriginGuard(app: FastifyInstance, port: number): void {
  const hosts = allowedHosts(port);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host;
    if (!host || !hosts.has(host.toLowerCase())) {
      return reply.code(403).send({ error: 'forbidden_host' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin.toLowerCase())) {
      return reply.code(403).send({ error: 'forbidden_origin' });
    }
  });
}
