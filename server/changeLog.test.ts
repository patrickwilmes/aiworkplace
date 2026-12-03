import { afterEach, describe, expect, it } from 'vitest';
import { workItemChanges } from './db/schema.ts';
import { HOST, testApp } from './testutil.ts';
import { CHANGE_RETENTION_MS, recordChange } from './workItems.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
const boot = async () => {
  const t = await testApp();
  close = () => t.app.close();
  return t.app;
};
type App = Awaited<ReturnType<typeof boot>>;
const send = (app: App, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: HOST, payload });
const kinds = (app: App) => app.ctx.db.db.select().from(workItemChanges).all().map((c) => c.kind);

describe('change log without a Sprint', () => {
  it('records to-do, note and Reference changes', async () => {
    const app = await boot();
    const w = (await send(app, 'POST', '/api/work-items', { key: 'A-1', title: 'A', status: 'In progress' })).json();
    const todo = (await send(app, 'POST', `/api/work-items/${w.id}/todos`, { text: 'x' })).json();
    await send(app, 'PATCH', `/api/todos/${todo.id}`, { done: true });
    await send(app, 'PATCH', `/api/todos/${todo.id}`, { done: false });
    await send(app, 'DELETE', `/api/todos/${todo.id}`);
    await send(app, 'PATCH', `/api/work-items/${w.id}`, { notesMd: 'hi' });
    const ref = (await send(app, 'POST', `/api/work-items/${w.id}/references`, { title: 'Doc', url: 'https://example.com/d' })).json();
    await send(app, 'DELETE', `/api/references/${ref.id}`);
    expect(kinds(app)).toEqual([
      'status', 'todo_added', 'todo_ticked', 'todo_unticked', 'todo_removed', 'note_edited', 'reference_added', 'reference_removed',
    ]);
  });

  it('prunes entries older than 30 days but keeps those an active Sprint still needs', async () => {
    const app = await boot();
    const d = app.ctx.db;
    const w = (await send(app, 'POST', '/api/work-items', { key: 'A-1', title: 'A', status: 'Inbox' })).json();
    const now = Date.now();
    recordChange(d, w.id, 'old', now - CHANGE_RETENTION_MS - 5_000);
    recordChange(d, w.id, 'trigger', now);
    expect(kinds(app)).not.toContain('old');

    d.sqlite.prepare('insert into sprints (started_at) values (?)').run(now - CHANGE_RETENTION_MS - 10_000);
    recordChange(d, w.id, 'needed', now - CHANGE_RETENTION_MS - 5_000);
    recordChange(d, w.id, 'trigger2', now);
    expect(kinds(app)).toContain('needed');
  });
});
