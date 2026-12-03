import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { HOST, testApp } from './testutil.ts';
import { bootLinked, cleanupFixtures, fixture, runner } from './gitfixture.ts';

afterAll(cleanupFixtures);
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
const boot = async () => {
  const t = await testApp();
  close = () => t.app.close();
  return t.app;
};
type App = Awaited<ReturnType<typeof boot>>;

const setReview = async (app: App, on: boolean) => {
  const current = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
  return app.inject({
    method: 'PUT', url: '/api/settings', headers: HOST,
    payload: { ...current, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: on },
  });
};
const start = (app: App, payload: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: '/api/sprints', headers: HOST, payload });
const end = async (app: App) => {
  const plan = await app.inject({ method: 'GET', url: '/api/sprints/current/end-plan', headers: HOST });
  const payload = plan.statusCode === 200 ? { confirm: true, planHash: plan.json().planHash } : { confirm: true, planHash: 'none' };
  return app.inject({ method: 'POST', url: '/api/sprints/current/end', headers: HOST, payload });
};
const current = async (app: App) => (await app.inject({ method: 'GET', url: '/api/sprints/current', headers: HOST })).json();

describe('Sprint Review toggle', () => {
  it('is off by default and can be switched on and off', async () => {
    const app = await boot();
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(s.sprintReviewEnabled).toBe(false);
    expect((await setReview(app, true)).json().sprintReviewEnabled).toBe(true);
    expect((await setReview(app, false)).json().sprintReviewEnabled).toBe(false);
  });

  it('cannot be switched off while a Sprint is active', async () => {
    const app = await boot();
    await setReview(app, true);
    expect((await start(app)).statusCode).toBe(201);
    const res = await setReview(app, false);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sprint_active');
    await end(app);
    expect((await setReview(app, false)).statusCode).toBe(200);
  });
});

describe('starting and ending a Sprint', () => {
  it('refuses to start while Sprint Review is off', async () => {
    const app = await boot();
    const res = await start(app);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('sprint_review_off');
  });

  it('starts with a date-range default name or a given name', async () => {
    const app = await boot();
    await setReview(app, true);
    const unnamed = (await start(app)).json();
    expect(unnamed.name).toMatch(/^[A-Z][a-z]{2} \d{1,2}( – [A-Z][a-z]{2} \d{1,2})?$/);
    expect(unnamed.endedAt).toBeNull();
    await end(app);
    const named = (await start(app, { name: '  Demo prep ' })).json();
    expect(named.name).toBe('Demo prep');
  });

  it('allows only one active Sprint', async () => {
    const app = await boot();
    await setReview(app, true);
    expect((await start(app)).statusCode).toBe(201);
    const second = await start(app);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('sprint_active');
  });

  it('ends the active Sprint and rejects ending when none is active', async () => {
    const app = await boot();
    await setReview(app, true);
    expect((await end(app)).statusCode).toBe(404);
    await start(app);
    expect((await current(app)).active.endedAt).toBeNull();
    const ended = await end(app);
    expect(ended.statusCode).toBe(200);
    expect(ended.json().endedAt).toEqual(expect.any(Number));
    const after = await current(app);
    expect(after.active).toBeNull();
    expect(after.hasSprints).toBe(true);
  });

  it('reports an empty state when there are no Sprints', async () => {
    const app = await boot();
    await setReview(app, true);
    expect(await current(app)).toEqual({ enabled: true, active: null, hasSprints: false });
  });
});

describe('live Dashboard', () => {
  const mk = async (app: App, key: string, status = 'Inbox') =>
    (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key, title: `T ${key}`, status } })).json();
  const patch = (app: App, id: number, payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload });
  const dash = async (app: App) => (await app.inject({ method: 'GET', url: '/api/sprints/current/dashboard', headers: HOST })).json();
  const keys = (items: Array<{ key: string }>) => items.map((i) => i.key);

  it('has no Dashboard without an active Sprint', async () => {
    const app = await boot();
    expect((await app.inject({ method: 'GET', url: '/api/sprints/current/dashboard', headers: HOST })).statusCode).toBe(404);
  });

  it('records changes made during the Sprint only, and groups members', async () => {
    const app = await boot();
    await setReview(app, true);
    const before = await mk(app, 'BEFORE', 'In progress');
    const untouched = await mk(app, 'UNTOUCHED', 'In progress');
    await patch(app, before.id, { title: 'edited outside a Sprint' });
    await start(app);
    expect(keys((await dash(app)).groups.flatMap((g: { items: [] }) => g.items))).toEqual([]);
    await patch(app, before.id, { notesMd: 'now in a Sprint' });
    await mk(app, 'REV', 'In review');
    await mk(app, 'TST', 'Testing');
    const done = await mk(app, 'DONE', 'In progress');
    await patch(app, done.id, { status: 'In review' });
    await patch(app, done.id, { status: 'Testing' });
    await patch(app, done.id, { status: 'Done' });
    const d = await dash(app);
    expect(keys(d.done)).toEqual(['DONE']);
    expect(d.groups.map((g: { status: string; items: Array<{ key: string }> }) => [g.status, keys(g.items)])).toEqual([
      ['In progress', ['BEFORE']],
      ['In review', ['REV']],
      ['Testing', ['TST']],
    ]);
    expect(JSON.stringify(d)).not.toContain(untouched.key);
  });

  it('excludes Inbox, Specifying and Ready', async () => {
    const app = await boot();
    await setReview(app, true);
    await start(app);
    await mk(app, 'A', 'Inbox');
    await mk(app, 'B', 'Specifying');
    await mk(app, 'C', 'Ready');
    const d = await dash(app);
    expect(d.done).toEqual([]);
    expect(d.groups).toEqual([]);
  });

  it('hides a Work Item that was Done before Start, and shows a reopened one under its Status', async () => {
    const app = await boot();
    await setReview(app, true);
    const old = await mk(app, 'OLD', 'Done');
    const reopened = await mk(app, 'REOPEN', 'Done');
    await start(app);
    await patch(app, old.id, { notesMd: 'stray edit' });
    await patch(app, reopened.id, { status: 'In progress' });
    const d = await dash(app);
    expect(d.done).toEqual([]);
    expect(d.groups.map((g: { status: string; items: Array<{ key: string }> }) => [g.status, keys(g.items)])).toEqual([['In progress', ['REOPEN']]]);
  });

  it('counts to-dos, Checklist Items and References as changes', async () => {
    const app = await boot();
    await setReview(app, true);
    const a = await mk(app, 'TODO', 'In progress');
    const b = await mk(app, 'REF', 'In progress');
    await start(app);
    await app.inject({ method: 'POST', url: `/api/work-items/${a.id}/todos`, headers: HOST, payload: { text: 'x' } });
    await app.inject({ method: 'POST', url: `/api/work-items/${b.id}/references`, headers: HOST, payload: { title: 'Doc', url: 'https://example.com/doc' } });
    const d = await dash(app);
    expect(keys(d.groups[0].items).sort()).toEqual(['REF', 'TODO']);
  });
});

describe('Explicit Members', () => {
  const mk = async (app: App, key: string, status = 'Inbox') =>
    (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key, title: `T ${key}`, status } })).json();
  const add = (app: App, id: number) =>
    app.inject({ method: 'PUT', url: `/api/sprints/current/members/${id}`, headers: HOST });
  const remove = (app: App, id: number) =>
    app.inject({ method: 'DELETE', url: `/api/sprints/current/members/${id}`, headers: HOST });
  const dash = async (app: App) => (await app.inject({ method: 'GET', url: '/api/sprints/current/dashboard', headers: HOST })).json();
  const all = (d: { done: Array<{ key: string }>; groups: Array<{ items: Array<{ key: string }> }> }) =>
    [...d.done, ...d.groups.flatMap((g) => g.items)].map((i) => i.key);

  it('rejects add and remove when no Sprint is active', async () => {
    const app = await boot();
    await setReview(app, true);
    const w = await mk(app, 'A', 'In progress');
    const res = await add(app, w.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('no_active_sprint');
    expect((await remove(app, w.id)).statusCode).toBe(409);
  });

  it('shows an Explicit Member with no other change, and removes it again', async () => {
    const app = await boot();
    await setReview(app, true);
    const w = await mk(app, 'A', 'In progress');
    await start(app);
    expect(all(await dash(app))).toEqual([]);
    expect((await add(app, w.id)).statusCode).toBe(204);
    expect((await add(app, w.id)).statusCode).toBe(204);
    const d = await dash(app);
    expect(all(d)).toEqual(['A']);
    expect(d.groups[0].items[0].explicit).toBe(true);
    expect((await remove(app, w.id)).statusCode).toBe(204);
    expect(all(await dash(app))).toEqual([]);
  });

  it('rejects Archived and unknown Work Items', async () => {
    const app = await boot();
    const w = await mk(app, 'A', 'Done');
    const plan = (await app.inject({ method: 'GET', url: `/api/work-items/${w.id}/archive-plan`, headers: HOST })).json();
    const archived = await app.inject({ method: 'POST', url: `/api/work-items/${w.id}/archive`, headers: HOST, payload: { confirm: true, planHash: plan.planHash } });
    expect(archived.statusCode).toBe(200);
    await setReview(app, true);
    await start(app);
    const res = await add(app, w.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('archived');
    expect((await add(app, 9999)).statusCode).toBe(404);
  });

  it('shows an Explicit Member that was Done before Start in the Done section', async () => {
    const app = await boot();
    await setReview(app, true);
    const w = await mk(app, 'OLD', 'Done');
    await start(app);
    expect(all(await dash(app))).toEqual([]);
    await add(app, w.id);
    expect((await dash(app)).done.map((i: { key: string }) => i.key)).toEqual(['OLD']);
  });

  it('does not carry over to the next Sprint', async () => {
    const app = await boot();
    await setReview(app, true);
    const w = await mk(app, 'A', 'In progress');
    await start(app);
    await add(app, w.id);
    await end(app);
    await start(app);
    expect(all(await dash(app))).toEqual([]);
  });
});

describe('commits on linked branches', () => {
  const commitAt = async (cwd: string, iso: string, msg: string) => {
    const r = await runner.run('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', msg], {
      cwd, env: { ...process.env, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_DATE: iso },
    });
    if (r.exitCode !== 0) throw new Error(r.stderr);
  };
  const dash = async (t: Awaited<ReturnType<typeof bootLinked>>) => (await t.call('GET', '/api/sprints/current/dashboard')).json();
  const members = (d: { groups: Array<{ items: Array<{ key: string }> }> }) => d.groups.flatMap((g) => g.items.map((i) => i.key));
  const prep = async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In progress' });
    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: true });
    await new Promise((r) => setTimeout(r, 1100)); // git dates have one-second resolution
    return { f, t };
  };

  it('makes a Work Item a member when a linked branch has a commit in the window', async () => {
    const { f, t } = await prep();
    await commitAt(f.wt, '2020-01-01T00:00:00Z', 'old work');
    await t.call('POST', '/api/sprints', {});
    expect(members(await dash(t))).toEqual([]);
    await commitAt(f.wt, new Date().toISOString(), 'terminal work');
    expect(members(await dash(t))).toEqual(['K-1']);
    await t.app.close();
  });

  it('ignores commits made after the Sprint ended window', async () => {
    const { f, t } = await prep();
    await t.call('POST', '/api/sprints', {});
    await commitAt(f.wt, '2099-01-01T00:00:00Z', 'future work');
    expect(members(await dash(t))).toEqual([]);
    await t.app.close();
  });
});
