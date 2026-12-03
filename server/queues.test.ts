import { afterEach, describe, expect, it } from 'vitest';
import { HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
const boot = async () => {
  const t = await testApp();
  close = () => t.app.close();
  return t.app;
};
type App = Awaited<ReturnType<typeof boot>>;
const create = (app: App, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/queues', headers: HOST, payload });
const workItems = async (app: App) =>
  (await app.inject({ method: 'GET', url: '/api/work-items', headers: HOST })).json() as Array<{ key: string; status: string }>;

describe('create a Queue from pasted entries', () => {
  it('creates Inbox Work Items in paste order', async () => {
    const app = await boot();
    const res = await create(app, { name: 'Sprint', entries: 'A-1 | First\nA-2 | Second\n\nA-3 | Third' });
    expect(res.statusCode).toBe(201);
    const { queue, rejected } = res.json();
    expect(rejected).toEqual([]);
    expect(queue.name).toBe('Sprint');
    expect(queue.items.map((i: { key: string; title: string; status: string }) => [i.key, i.title, i.status])).toEqual([
      ['A-1', 'First', 'Inbox'], ['A-2', 'Second', 'Inbox'], ['A-3', 'Third', 'Inbox'],
    ]);
    expect(await workItems(app)).toHaveLength(3);
  });

  it('mixes supplied keys and generated Q-n keys', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'Bare one\nX-1 | Keyed\nBare two' })).json();
    expect(queue.items.map((i: { key: string }) => i.key)).toEqual(['Q-1', 'X-1', 'Q-2']);
  });

  it('never reuses a generated number, even after deletion or across Queues', async () => {
    const app = await boot();
    const first = (await create(app, { entries: 'one\ntwo' })).json().queue;
    await app.inject({ method: 'DELETE', url: `/api/work-items/${first.items[1].id}`, headers: HOST });
    const second = (await create(app, { entries: 'three' })).json().queue;
    expect(second.items[0].key).toBe('Q-3');
  });

  it('rejects only a clashing line, including one that looks like a generated key', async () => {
    const app = await boot();
    await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: 'Q-1', title: 'taken' } });
    await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: 'A-1', title: 'taken' } });
    const { queue, rejected } = (await create(app, { entries: 'A-1 | Clash\nQ-1 | Clash 2\nok | Fine\nBare' })).json();
    expect(rejected.map((r: { line: number }) => r.line)).toEqual([1, 2]);
    expect(rejected[0].message).toMatch(/already exists/);
    expect(queue.items.map((i: { key: string }) => i.key)).toEqual(['ok', 'Q-2']);
  });

  it('defaults the name to "Queue <date>" and allows several Queues', async () => {
    const app = await boot();
    const a = (await create(app, { entries: 'a' })).json().queue;
    await create(app, { name: 'Other', entries: 'b' });
    expect(a.name).toMatch(/^Queue \d{4}-\d{2}-\d{2}$/);
    const list = (await app.inject({ method: 'GET', url: '/api/queues', headers: HOST })).json();
    expect(list).toHaveLength(2);
  });

  it('shows items in order with their current Status in the Queue view', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a\nb' })).json();
    await app.inject({ method: 'PATCH', url: `/api/work-items/${queue.items[0].id}`, headers: HOST, payload: { status: 'Specifying' } });
    const view = (await app.inject({ method: 'GET', url: `/api/queues/${queue.id}`, headers: HOST })).json();
    expect(view.items.map((i: { status: string }) => i.status)).toEqual(['Specifying', 'Inbox']);
    expect((await app.inject({ method: 'GET', url: '/api/queues/999', headers: HOST })).statusCode).toBe(404);
  });
});
