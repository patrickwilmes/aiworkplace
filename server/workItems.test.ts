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
const post = (app: App, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload });

describe('work items', () => {
  it('works with no Jira and no repos', async () => {
    const app = await boot();
    const res = await post(app, { key: 'my-idea', title: 'Try the thing' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ key: 'my-idea', status: 'Inbox', jiraKey: null });
    const list = (await app.inject({ method: 'GET', url: '/api/work-items', headers: HOST })).json();
    expect(list).toHaveLength(1);
  });

  it('supports the Testing status: create in it, move to and from it', async () => {
    const app = await boot();
    const c = (await post(app, { key: 'T-1', title: 't', status: 'Testing' })).json();
    expect(c.status).toBe('Testing');
    const patch = (status: string) =>
      app.inject({ method: 'PATCH', url: `/api/work-items/${c.id}`, headers: HOST, payload: { status } });
    expect((await patch('Done')).json().status).toBe('Done');
    expect((await patch('Testing')).json().status).toBe('Testing');
    expect((await patch('In review')).json().status).toBe('In review');
  });

  it('rejects a duplicate key with a clear message, case-insensitively', async () => {
    const app = await boot();
    await post(app, { key: 'ABC-1', title: 'one' });
    for (const key of ['ABC-1', 'abc-1']) {
      const res = await post(app, { key, title: 'two' });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toMatch(/already exists/);
    }
  });

  it('validates key and title', async () => {
    const app = await boot();
    expect((await post(app, { key: '', title: 'x' })).statusCode).toBe(400);
    expect((await post(app, { key: 'has space', title: 'x' })).statusCode).toBe(400);
    expect((await post(app, { key: 'ok', title: '  ' })).statusCode).toBe(400);
    expect((await post(app, { key: 'ok', title: 'x', status: 'Bogus' })).statusCode).toBe(400);
  });

  it('edits status manually, bumps lastActivityAt, and never changes the key', async () => {
    const app = await boot();
    const created = (await post(app, { key: 'K-1', title: 'a' })).json();
    await new Promise((r) => setTimeout(r, 5));
    const res = await app.inject({
      method: 'PATCH', url: `/api/work-items/${created.id}`, headers: HOST,
      payload: { status: 'In progress', title: 'b', jiraKey: 'PROJ-9', key: 'HACK' },
    });
    expect(res.statusCode).toBe(200);
    const item = res.json();
    expect(item).toMatchObject({ key: 'K-1', status: 'In progress', title: 'b', jiraKey: 'PROJ-9' });
    expect(item.lastActivityAt).toBeGreaterThan(created.lastActivityAt);
    expect(item.createdAt).toBe(created.createdAt);
  });

  it('can clear the Jira key', async () => {
    const app = await boot();
    const c = (await post(app, { key: 'K-2', title: 'a', jiraKey: 'P-1' })).json();
    const res = await app.inject({ method: 'PATCH', url: `/api/work-items/${c.id}`, headers: HOST, payload: { jiraKey: '' } });
    expect(res.json().jiraKey).toBeNull();
  });

  it('returns 404 for unknown ids and supports delete', async () => {
    const app = await boot();
    expect((await app.inject({ method: 'GET', url: '/api/work-items/999', headers: HOST })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/work-items/abc', headers: HOST })).statusCode).toBe(404);
    const c = (await post(app, { key: 'K-3', title: 'a' })).json();
    expect((await app.inject({ method: 'DELETE', url: `/api/work-items/${c.id}`, headers: HOST })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/work-items/${c.id}`, headers: HOST })).statusCode).toBe(404);
  });

  it('publishes a change event for live refresh', async () => {
    const t = await testApp();
    close = () => t.app.close();
    const events: string[] = [];
    t.app.ctx.hub.subscribe((e) => events.push(e.type));
    await post(t.app, { key: 'K-4', title: 'a' });
    expect(events).toContain('work-items');
  });
});

describe('Awaiting Deploy', () => {
  const settingsWith = async (app: App, awaitingDeployEnabled: boolean) => {
    const cur = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    return app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...cur, jiraTokenSet: undefined, feedbackTokenSet: undefined, awaitingDeployEnabled } });
  };

  it('is off by default and refuses items in it', async () => {
    const app = await boot();
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json().awaitingDeployEnabled).toBe(false);
    const res = await post(app, { key: 'A-1', title: 'a', status: 'Awaiting Deploy' });
    expect(res.statusCode).toBe(400);
    const c = (await post(app, { key: 'A-2', title: 'a' })).json();
    const patch = await app.inject({ method: 'PATCH', url: `/api/work-items/${c.id}`, headers: HOST, payload: { status: 'Awaiting Deploy' } });
    expect(patch.statusCode).toBe(400);
  });

  it('accepts items in it once on, and refuses turning off while occupied, naming them', async () => {
    const app = await boot();
    expect((await settingsWith(app, true)).statusCode).toBe(200);
    const c = (await post(app, { key: 'A-3', title: 'a', status: 'Awaiting Deploy' })).json();
    expect(c.status).toBe('Awaiting Deploy');
    const off = await settingsWith(app, false);
    expect(off.statusCode).toBe(409);
    expect(off.json().message).toContain('A-3');
    await app.inject({ method: 'PATCH', url: `/api/work-items/${c.id}`, headers: HOST, payload: { status: 'Done' } });
    expect((await settingsWith(app, false)).statusCode).toBe(200);
  });
});
