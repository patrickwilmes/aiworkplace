import { afterEach, describe, expect, it } from 'vitest';
import type { JiraClient } from './jira.ts';
import type { Db } from './db/index.ts';
import { links } from './db/schema.ts';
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
    await app.inject({ method: 'PATCH', url: `/api/work-items/${queue.items[0].id}`, headers: HOST, payload: { status: 'Ready' } });
    const view = (await app.inject({ method: 'GET', url: `/api/queues/${queue.id}`, headers: HOST })).json();
    expect(view.items.map((i: { status: string }) => i.status)).toEqual(['Ready', 'Inbox']);
    expect((await app.inject({ method: 'GET', url: '/api/queues/999', headers: HOST })).statusCode).toBe(404);
  });
});

describe('add existing Work Items and Inbox Tickets to a Queue', () => {
  const add = (app: App, id: number, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/queues/${id}/items`, headers: HOST, payload });
  const mkItem = async (app: App, key: string, status = 'Ready') =>
    (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key, title: key, status } })).json();

  it('appends a Work Item of any Status at the end, Status unchanged', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a' })).json();
    const w = await mkItem(app, 'W-1', 'In progress');
    const res = await add(app, queue.id, { workItemId: w.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().items.map((i: { key: string; status: string }) => [i.key, i.status])).toEqual([['Q-1', 'Inbox'], ['W-1', 'In progress']]);
  });

  it('refuses a Work Item already in a Queue', async () => {
    const app = await boot();
    const a = (await create(app, { entries: 'a' })).json().queue;
    const b = (await create(app, { entries: 'b' })).json().queue;
    const res = await add(app, b.id, { workItemId: a.items[0].id });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/already in a Queue/);
    expect((await add(app, a.id, { workItemId: a.items[0].id })).statusCode).toBe(409);
  });

  it('turns an Inbox Ticket into a Work Item with the Ticket linked', async () => {
    const jiraClient = (): JiraClient => ({
      search: async () => [{ key: 'P-1', summary: 'Do it', status: 'To Do' }],
      createIssue: async () => ({ key: 'X-1' }),
    });
    const t = await testApp({ jiraClient });
    close = () => t.app.close();
    const s = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    await t.app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...s, jiraTokenSet: undefined, jiraHost: 'jira.example.com', jiraEmail: 'me@example.com' } });
    await t.app.inject({ method: 'PUT', url: '/api/settings/jira-token', headers: HOST, payload: { token: 'tok' } });
    await t.app.inject({ method: 'POST', url: '/api/inbox/sync', headers: HOST });
    const { queue } = (await create(t.app, { entries: 'a' })).json();
    const res = await add(t.app, queue.id, { ticketKey: 'P-1' });
    expect(res.statusCode).toBe(201);
    expect(res.json().items.map((i: { key: string }) => i.key)).toEqual(['Q-1', 'P-1']);
    const items = (await t.app.inject({ method: 'GET', url: '/api/work-items', headers: HOST })).json() as Array<{ key: string; jiraKey: string | null }>;
    expect(items.find((i) => i.key === 'P-1')?.jiraKey).toBe('P-1');
    expect((await add(t.app, queue.id, { ticketKey: 'P-1' })).statusCode).toBe(409);
    expect((await add(t.app, queue.id, { ticketKey: 'NOPE-1' })).statusCode).toBe(404);
  });

  it('404s for an unknown Queue or Work Item and 400s a bad body', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a' })).json();
    expect((await add(app, 999, { workItemId: 1 })).statusCode).toBe(404);
    expect((await add(app, queue.id, { workItemId: 999 })).statusCode).toBe(404);
    expect((await add(app, queue.id, {})).statusCode).toBe(400);
  });
});

describe('Specifying order rule and Worktree gate', () => {
  const setup = async (entries: string) => {
    const t = await testApp();
    close = () => t.app.close();
    const { queue } = (await create(t.app, { entries })).json();
    return { app: t.app, queue, db: t.app.ctx.db };
  };
  const giveWorktree = (db: Db, id: number) =>
    db.db.insert(links).values({ workItemId: id, repoPath: '/r', branch: `b${id}`, worktreePath: `/wt/${id}`, createdAt: 1 }).run();
  const move = (app: App, id: number, status: string) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status } });
  const view = async (app: App, id: number) =>
    (await app.inject({ method: 'GET', url: `/api/queues/${id}`, headers: HOST })).json();

  it('refuses Specifying without a Worktree, naming the reason', async () => {
    const { app, queue } = await setup('a');
    const res = await move(app, queue.items[0].id, 'Specifying');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Worktree/);
  });

  it('refuses item N while an earlier item has not reached Ready, then allows it', async () => {
    const { app, queue, db } = await setup('a\nb');
    const [a, b] = queue.items;
    giveWorktree(db, a.id);
    giveWorktree(db, b.id);
    const blocked = await move(app, b.id, 'Specifying');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().message).toMatch(/Q-1/);
    expect((await move(app, a.id, 'Specifying')).statusCode).toBe(200);
    expect((await move(app, b.id, 'Specifying')).statusCode).toBe(409);
    expect((await move(app, a.id, 'Ready')).statusCode).toBe(200);
    expect((await move(app, b.id, 'Specifying')).statusCode).toBe(200);
  });

  it('does not re-block later items when an earlier one goes back to Specifying', async () => {
    const { app, queue, db } = await setup('a\nb');
    const [a, b] = queue.items;
    giveWorktree(db, a.id);
    giveWorktree(db, b.id);
    await move(app, a.id, 'Specifying');
    await move(app, a.id, 'Ready');
    await move(app, b.id, 'Specifying');
    expect((await move(app, a.id, 'Specifying')).statusCode).toBe(200);
    expect((await move(app, b.id, 'Ready')).statusCode).toBe(200);
  });

  it('leaves standalone Work Items alone', async () => {
    const { app } = await setup('a');
    const w = (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: 'S-1', title: 's' } })).json();
    expect((await move(app, w.id, 'Specifying')).statusCode).toBe(200);
  });

  it('highlights the item to specify next in the Queue view', async () => {
    const { app, queue, db } = await setup('a\nb');
    const [a] = queue.items;
    expect((await view(app, queue.id)).items.map((i: { specifyNext: boolean }) => i.specifyNext)).toEqual([true, false]);
    giveWorktree(db, a.id);
    await move(app, a.id, 'Specifying');
    expect((await view(app, queue.id)).items.map((i: { specifyNext: boolean }) => i.specifyNext)).toEqual([false, false]);
    await move(app, a.id, 'Ready');
    expect((await view(app, queue.id)).items.map((i: { specifyNext: boolean }) => i.specifyNext)).toEqual([false, true]);
  });
});

describe('Defer to end and remove from Queue', () => {
  const setup = async (entries: string) => {
    const t = await testApp();
    close = () => t.app.close();
    const { queue } = (await create(t.app, { entries })).json();
    for (const i of queue.items) {
      t.app.ctx.db.db.insert(links).values({ workItemId: i.id, repoPath: '/r', branch: `b${i.id}`, worktreePath: `/wt/${i.id}`, createdAt: 1 }).run();
    }
    return { app: t.app, queue };
  };
  const defer = (app: App, q: number, id: number) =>
    app.inject({ method: 'POST', url: `/api/queues/${q}/items/${id}/defer`, headers: HOST });
  const remove = (app: App, q: number, id: number) =>
    app.inject({ method: 'DELETE', url: `/api/queues/${q}/items/${id}`, headers: HOST });
  const move = (app: App, id: number, status: string) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status } });
  const keys = (q: { items: Array<{ key: string }> }) => q.items.map((i) => i.key);

  it('moves a deferred item to the end and marks it Deferred', async () => {
    const { app, queue } = await setup('a\nb\nc');
    const res = await defer(app, queue.id, queue.items[0].id);
    expect(res.statusCode).toBe(200);
    expect(keys(res.json())).toEqual(['Q-2', 'Q-3', 'Q-1']);
    expect(res.json().items.map((i: { deferred: boolean }) => i.deferred)).toEqual([false, false, true]);
  });

  it('a Deferred item no longer blocks later items from Specifying', async () => {
    const { app, queue } = await setup('a\nb\nc');
    const [a, b, c] = queue.items;
    expect((await move(app, c.id, 'Specifying')).statusCode).toBe(409);
    await defer(app, queue.id, a.id);
    await defer(app, queue.id, b.id);
    expect((await move(app, c.id, 'Specifying')).statusCode).toBe(200);
  });

  it('a Deferred item comes around again once it is at Specifying', async () => {
    const { app, queue } = await setup('a\nb');
    const [a] = queue.items;
    await defer(app, queue.id, a.id);
    expect((await move(app, a.id, 'Specifying')).statusCode).toBe(409);
    const [, b] = queue.items;
    await move(app, b.id, 'Specifying');
    await move(app, b.id, 'Ready');
    expect((await move(app, a.id, 'Specifying')).statusCode).toBe(200);
    const view = (await app.inject({ method: 'GET', url: `/api/queues/${queue.id}`, headers: HOST })).json();
    expect(view.items.find((i: { id: number }) => i.id === a.id).deferred).toBe(false);
  });

  it('removing keeps the Work Item and its Status and closes ranks', async () => {
    const { app, queue } = await setup('a\nb\nc');
    const [a, b] = queue.items;
    const res = await remove(app, queue.id, a.id);
    expect(res.statusCode).toBe(200);
    expect(keys(res.json())).toEqual(['Q-2', 'Q-3']);
    expect(res.json().items.map((i: { position: number }) => i.position)).toEqual([0, 1]);
    const items = await workItems(app);
    expect(items).toHaveLength(3);
    expect(items.find((i) => i.key === 'Q-1')!.status).toBe('Inbox');
    expect((await move(app, a.id, 'Specifying')).statusCode).toBe(200);
  });

  it('404s for an item that is not in the Queue', async () => {
    const { app, queue } = await setup('a');
    expect((await defer(app, queue.id, 999)).statusCode).toBe(404);
    expect((await remove(app, 999, queue.items[0].id)).statusCode).toBe(404);
  });

  it('offers no other way to reorder items', async () => {
    const { app, queue } = await setup('a\nb');
    const res = await app.inject({ method: 'PATCH', url: `/api/queues/${queue.id}/items/${queue.items[1].id}`, headers: HOST, payload: { position: 0 } });
    expect(res.statusCode).toBe(404);
  });
});

describe('Queue completion and history', () => {
  const patch = (app: App, id: number, status: string) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status } });
  const list = async (app: App, state?: string) =>
    (await app.inject({ method: 'GET', url: `/api/queues${state ? `?state=${state}` : ''}`, headers: HOST })).json() as Array<{ id: number; finishedAt: number | null }>;
  const archive = async (app: App, id: number) => {
    const plan = (await app.inject({ method: 'GET', url: `/api/work-items/${id}/archive-plan`, headers: HOST })).json();
    return app.inject({ method: 'POST', url: `/api/work-items/${id}/archive`, headers: HOST, payload: { confirm: true, planHash: plan.planHash } });
  };

  it('keeps a Queue active while any item is not Done', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a\nb' })).json();
    await patch(app, queue.items[0].id, 'Done');
    expect((await list(app)).map((q) => q.id)).toEqual([queue.id]);
    expect(await list(app, 'finished')).toEqual([]);
  });

  it('finishes a Queue when every item is Done and keeps it as history', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a\nb' })).json();
    const other = (await create(app, { entries: 'c' })).json().queue;
    for (const i of queue.items) expect((await patch(app, i.id, 'Done')).statusCode).toBe(200);
    expect((await list(app)).map((q) => q.id)).toEqual([other.id]);
    const history = await list(app, 'finished');
    expect(history.map((q) => q.id)).toEqual([queue.id]);
    expect(history[0]?.finishedAt).toBeTypeOf('number');
    const view = (await app.inject({ method: 'GET', url: `/api/queues/${queue.id}`, headers: HOST })).json();
    expect(view.items).toHaveLength(2);
  });

  it('reopens a finished Queue when an item moves back out of Done', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a' })).json();
    await patch(app, queue.items[0].id, 'Done');
    await patch(app, queue.items[0].id, 'In progress');
    expect((await list(app)).map((q) => q.id)).toEqual([queue.id]);
  });

  it('archiving a Work Item removes it from its Queue', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a\nb' })).json();
    for (const i of queue.items) await patch(app, i.id, 'Done');
    expect((await archive(app, queue.items[0].id)).statusCode).toBe(200);
    const view = (await app.inject({ method: 'GET', url: `/api/queues/${queue.id}`, headers: HOST })).json();
    expect(view.items.map((i: { key: string }) => i.key)).toEqual([queue.items[1].key]);
    expect(view.items[0]?.position).toBe(0);
  });

  it('a Queue whose last item is archived stays in history', async () => {
    const app = await boot();
    const { queue } = (await create(app, { entries: 'a' })).json();
    await patch(app, queue.items[0].id, 'Done');
    expect((await archive(app, queue.items[0].id)).statusCode).toBe(200);
    expect((await list(app, 'finished')).map((q) => q.id)).toEqual([queue.id]);
    expect(await list(app)).toEqual([]);
  });
});
