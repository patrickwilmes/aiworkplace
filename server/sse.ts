import type { FastifyInstance } from 'fastify';
import type { SseEvent } from '../shared/schemas.ts';

type Client = (event: SseEvent) => void;

/** In-process pub/sub fanned out to connected browsers over SSE. */
export class EventHub {
  private clients = new Set<Client>();
  /** Called with the new client count whenever a browser connects or disconnects. */
  onSize?: (n: number) => void;
  publish(event: SseEvent): void {
    for (const c of this.clients) c(event);
  }
  subscribe(client: Client): () => void {
    this.clients.add(client);
    this.onSize?.(this.clients.size);
    return () => {
      this.clients.delete(client);
      this.onSize?.(this.clients.size);
    };
  }
  get size(): number {
    return this.clients.size;
  }
}

export function registerSse(app: FastifyInstance, hub: EventHub): void {
  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    const send = (e: SseEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    send({ type: 'hello' });
    const unsubscribe = hub.subscribe(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });
}
