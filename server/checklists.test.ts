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

const setList = (app: App, status: string, items: { id?: string; text: string }[]) =>
  app.inject({ method: 'PUT', url: `/api/settings/checklists/${encodeURIComponent(status)}`, headers: HOST, payload: { items } });
const create = async (app: App, status = 'Inbox') =>
  (await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: `K-${Math.random()}`, title: 't', status } })).json();
const sections = async (app: App, id: number) =>
  (await app.inject({ method: 'GET', url: `/api/work-items/${id}/checklists`, headers: HOST })).json() as
    { status: string; state: string; skipped: boolean; items: { id: string; text: string; ticked: boolean }[] }[];
const tick = (app: App, id: number, itemId: string, ticked = true) =>
  app.inject({ method: 'PUT', url: `/api/work-items/${id}/checklist-items/${itemId}`, headers: HOST, payload: { ticked } });
const items = (s: Awaited<ReturnType<typeof sections>>, status: string) => s.find((x) => x.status === status)!.items;

describe('status checklist templates', () => {
  it('start empty and appear in settings once set', async () => {
    const app = await boot();
    const before = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(before.checklists).toEqual({});
    const res = await setList(app, 'Ready', [{ text: '  Self-review  ' }, { text: 'Smoke test' }]);
    expect(res.statusCode).toBe(200);
    expect(res.json().checklists.Ready.map((i: { text: string }) => i.text)).toEqual(['Self-review', 'Smoke test']);
  });

  it('rejects empty and overlong text, Archived and unknown Statuses', async () => {
    const app = await boot();
    expect((await setList(app, 'Ready', [{ text: '   ' }])).statusCode).toBe(400);
    expect((await setList(app, 'Ready', [{ text: 'x'.repeat(201) }])).statusCode).toBe(400);
    expect((await setList(app, 'Archived', [{ text: 'a' }])).statusCode).toBe(404);
    expect((await setList(app, 'Nope', [{ text: 'a' }])).statusCode).toBe(404);
  });

  it('is kept while Awaiting Deploy is off and not shown on Work Items', async () => {
    const app = await boot();
    await setList(app, 'Awaiting Deploy', [{ text: 'Deployed' }]);
    const settings = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(settings.checklists['Awaiting Deploy']).toHaveLength(1);
    const wi = await create(app);
    expect((await sections(app, wi.id)).map((s) => s.status)).not.toContain('Awaiting Deploy');
    await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...settings, awaitingDeployEnabled: true } });
    expect(items(await sections(app, wi.id), 'Awaiting Deploy').map((i) => i.text)).toEqual(['Deployed']);
  });

  it('keeps checklists when general settings are saved', async () => {
    const app = await boot();
    await setList(app, 'Ready', [{ text: 'a' }]);
    const settings = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    const rest = { ...settings, checklists: undefined };
    await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: rest });
    const after = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(after.checklists.Ready).toHaveLength(1);
  });
});

describe('ticking', () => {
  it('shows current, past (tickable) and future (locked) sections; ticks toggle', async () => {
    const app = await boot();
    const wi = await create(app, 'Specifying');
    await setList(app, 'Inbox', [{ text: 'past item' }]);
    await setList(app, 'Specifying', [{ text: 'current item' }]);
    await setList(app, 'Ready', [{ text: 'future item' }]);
    const s = await sections(app, wi.id);
    expect(s.map((x) => x.state).slice(0, 3)).toEqual(['past', 'current', 'future']);
    expect(s.map((x) => x.status)).not.toContain('Archived');

    const [past, cur, fut] = ['Inbox', 'Specifying', 'Ready'].map((st) => items(s, st)[0]!);
    expect((await tick(app, wi.id, past!.id)).statusCode).toBe(200); // late ticking
    expect((await tick(app, wi.id, cur!.id)).statusCode).toBe(200);
    const res = await tick(app, wi.id, fut!.id);
    expect(res.statusCode).toBe(409);
    const after = await sections(app, wi.id);
    expect(items(after, 'Inbox')[0]!.ticked).toBe(true);
    expect(items(after, 'Specifying')[0]!.ticked).toBe(true);
    expect(items(after, 'Ready')[0]!.ticked).toBe(false);
    await tick(app, wi.id, cur!.id, false);
    expect(items(await sections(app, wi.id), 'Specifying')[0]!.ticked).toBe(false);
  });

  it('returns 404 for unknown items and Work Items', async () => {
    const app = await boot();
    const wi = await create(app);
    expect((await tick(app, wi.id, 'nope')).statusCode).toBe(404);
    expect((await tick(app, 9999, 'nope')).statusCode).toBe(404);
  });

  it('applies template edits live and keeps ticks across rename and reorder', async () => {
    const app = await boot();
    const settings = (await setList(app, 'Inbox', [{ text: 'one' }, { text: 'two' }])).json();
    const [one, two] = settings.checklists.Inbox as { id: string; text: string }[];
    const a = await create(app);
    const b = await create(app);
    await tick(app, a.id, one!.id);
    await tick(app, a.id, two!.id);

    await setList(app, 'Inbox', [{ id: two!.id, text: 'two renamed' }, { id: one!.id, text: 'one' }, { text: 'three' }]);
    const sa = items(await sections(app, a.id), 'Inbox');
    expect(sa.map((i) => [i.text, i.ticked])).toEqual([['two renamed', true], ['one', true], ['three', false]]);
    expect(items(await sections(app, b.id), 'Inbox').map((i) => i.text)).toEqual(['two renamed', 'one', 'three']);

    await setList(app, 'Inbox', [{ id: one!.id, text: 'one' }]);
    expect(items(await sections(app, a.id), 'Inbox').map((i) => i.text)).toEqual(['one']);
    expect((await tick(app, a.id, two!.id)).statusCode).toBe(404);
  });

  it('starts all unticked for existing Work Items and leaves to-dos alone', async () => {
    const app = await boot();
    const wi = await create(app, 'Done');
    await app.inject({ method: 'POST', url: `/api/work-items/${wi.id}/todos`, headers: HOST, payload: { text: 'a todo' } });
    await setList(app, 'Inbox', [{ text: 'x' }]);
    expect(items(await sections(app, wi.id), 'Inbox')[0]!.ticked).toBe(false);
    const todos = (await app.inject({ method: 'GET', url: `/api/work-items/${wi.id}/todos`, headers: HOST })).json();
    expect(todos).toHaveLength(1);
  });
});

describe('transition rules: one-step moves and Archive', () => {
  const move = (app: App, id: number, status: string) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status } });
  const statusOf = async (app: App, id: number) =>
    (await app.inject({ method: 'GET', url: `/api/work-items/${id}`, headers: HOST })).json().status;

  it('blocks a one-step forward move while items are unticked, listing them', async () => {
    const app = await boot();
    await setList(app, 'Inbox', [{ text: 'Triage' }, { text: 'Label' }]);
    const wi = await create(app);
    const res = await move(app, wi.id, 'Specifying');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'move_blocked', openItems: ['Triage', 'Label'] });
    expect(await statusOf(app, wi.id)).toBe('Inbox');
    const first = items(await sections(app, wi.id), 'Inbox')[0]!;
    await tick(app, wi.id, first.id);
    expect((await move(app, wi.id, 'Specifying')).json().openItems).toEqual(['Label']);
    await tick(app, wi.id, items(await sections(app, wi.id), 'Inbox')[1]!.id);
    expect((await move(app, wi.id, 'Specifying')).statusCode).toBe(200);
  });

  it('never blocks on an empty checklist, nor a backward move', async () => {
    const app = await boot();
    await setList(app, 'Ready', [{ text: 'Plan' }]);
    const wi = await create(app, 'Ready');
    expect((await move(app, wi.id, 'Specifying')).statusCode).toBe(200);
    expect((await move(app, wi.id, 'Inbox')).statusCode).toBe(200);
    expect((await move(app, wi.id, 'Specifying')).statusCode).toBe(200);
  });

  it('applies to creating a Work Item directly one step after Inbox', async () => {
    const app = await boot();
    await setList(app, 'Inbox', [{ text: 'Triage' }]);
    const res = await app.inject({ method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: 'N-1', title: 't', status: 'Specifying' } });
    expect(res.statusCode).toBe(409);
    expect(res.json().openItems).toEqual(['Triage']);
  });

  it('uses the effective lifecycle: Testing to Done is one step while Awaiting Deploy is off', async () => {
    const app = await boot();
    await setList(app, 'Testing', [{ text: 'Verify' }]);
    const wi = await create(app, 'Testing');
    expect((await move(app, wi.id, 'Done')).json().openItems).toEqual(['Verify']);
  });

  it('allows Archive only from Done and while Done is complete', async () => {
    const app = await boot();
    const wi = await create(app, 'In review');
    const plan = (id: number) => app.inject({ method: 'GET', url: `/api/work-items/${id}/archive-plan`, headers: HOST });
    expect((await plan(wi.id)).statusCode).toBe(409);
    await setList(app, 'Done', [{ text: 'Announce' }]);
    await move(app, wi.id, 'Testing');
    await move(app, wi.id, 'Done');
    const res = await plan(wi.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().openItems).toEqual(['Announce']);
    const post = await app.inject({ method: 'POST', url: `/api/work-items/${wi.id}/archive`, headers: HOST, payload: { confirm: true, planHash: 'x' } });
    expect(post.json().error).toBe('move_blocked');
    await tick(app, wi.id, items(await sections(app, wi.id), 'Done')[0]!.id);
    expect((await plan(wi.id)).statusCode).toBe(200);
  });
});

describe('acknowledged jumps and Skipped Statuses', () => {
  const move = (app: App, id: number, status: string, acknowledgedSkips?: string[]) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status, acknowledgedSkips } });
  const skipped = async (app: App, id: number) => (await sections(app, id)).filter((s) => s.skipped).map((s) => s.status);

  it('refuses a jump with incomplete checklists, listing them per Status', async () => {
    const app = await boot();
    await setList(app, 'Inbox', [{ text: 'a' }]);
    await setList(app, 'Specifying', [{ text: 'b' }, { text: 'c' }]);
    const wi = await create(app);
    const res = await move(app, wi.id, 'In progress');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: 'needs_acknowledgement',
      incomplete: [{ status: 'Inbox', openItems: ['a'] }, { status: 'Specifying', openItems: ['b', 'c'] }],
    });
    expect((await move(app, wi.id, 'In progress', ['Inbox'])).statusCode).toBe(409);
  });

  it('goes through with acknowledgement and shows Skipped Statuses until ticked', async () => {
    const app = await boot();
    await setList(app, 'Inbox', [{ text: 'a' }]);
    await setList(app, 'Specifying', [{ text: 'b' }]);
    const wi = await create(app);
    const res = await move(app, wi.id, 'In progress', ['Inbox', 'Specifying']);
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('In progress');
    expect(await skipped(app, wi.id)).toEqual(['Inbox', 'Specifying']);
    await tick(app, wi.id, items(await sections(app, wi.id), 'Inbox')[0]!.id);
    expect(await skipped(app, wi.id)).toEqual(['Specifying']);
    await tick(app, wi.id, items(await sections(app, wi.id), 'Specifying')[0]!.id);
    expect(await skipped(app, wi.id)).toEqual([]);
  });

  it('lets a clean jump through without acknowledgement and marks nothing', async () => {
    const app = await boot();
    await setList(app, 'Specifying', [{ text: 'b' }]);
    const wi = await create(app);
    expect((await move(app, wi.id, 'Ready')).statusCode).toBe(409);
    await setList(app, 'Specifying', []);
    expect((await move(app, wi.id, 'In progress')).statusCode).toBe(200);
    expect(await skipped(app, wi.id)).toEqual([]);
  });

  it('applies the same rule when creating directly in a later Status', async () => {
    const app = await boot();
    await setList(app, 'Inbox', [{ text: 'a' }]);
    const mk = (extra: object) => app.inject({
      method: 'POST', url: '/api/work-items', headers: HOST, payload: { key: `N-${Math.random()}`, title: 't', status: 'In progress', ...extra },
    });
    const refused = await mk({});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().incomplete).toEqual([{ status: 'Inbox', openItems: ['a'] }]);
    const ok = await mk({ acknowledgedSkips: ['Inbox'] });
    expect(ok.statusCode).toBe(201);
    expect(await skipped(app, ok.json().id)).toEqual(['Inbox']);
  });
});

describe('backward-move resets', () => {
  const move = (app: App, id: number, status: string, acknowledgedSkips?: string[]) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload: { status, acknowledgedSkips } });
  const ticked = async (app: App, id: number) =>
    (await sections(app, id)).filter((s) => s.items.some((i) => i.ticked)).map((s) => s.status);

  it('resets ticks from the landing Status through the Status left, keeping earlier ones', async () => {
    const app = await boot();
    for (const s of ['Inbox', 'Specifying', 'Ready', 'In progress']) await setList(app, s, [{ text: s }]);
    const wi = await create(app);
    const next: Record<string, string> = { Inbox: 'Specifying', Specifying: 'Ready', Ready: 'In progress' };
    for (const s of ['Inbox', 'Specifying', 'Ready']) {
      await tick(app, wi.id, items(await sections(app, wi.id), s)[0]!.id);
      expect((await move(app, wi.id, next[s]!)).statusCode).toBe(200);
    }
    await tick(app, wi.id, items(await sections(app, wi.id), 'In progress')[0]!.id);
    expect(await ticked(app, wi.id)).toEqual(['Inbox', 'Specifying', 'Ready', 'In progress']);
    expect((await move(app, wi.id, 'Specifying')).statusCode).toBe(200);
    expect(await ticked(app, wi.id)).toEqual(['Inbox']);
  });

  it('clears skip acknowledgements and markers in the reset range', async () => {
    const app = await boot();
    await setList(app, 'Specifying', [{ text: 'b' }]);
    await setList(app, 'Inbox', [{ text: 'a' }]);
    const wi = await create(app);
    await move(app, wi.id, 'In progress', ['Inbox', 'Specifying']);
    expect((await sections(app, wi.id)).filter((s) => s.skipped).length).toBe(2);
    await move(app, wi.id, 'Specifying');
    expect((await sections(app, wi.id)).filter((s) => s.skipped).map((s) => s.status)).toEqual(['Inbox']);
    await move(app, wi.id, 'Inbox');
    expect((await sections(app, wi.id)).filter((s) => s.skipped)).toEqual([]);
  });
});

describe('card progress', () => {
  const progress = async (app: App) =>
    (await app.inject({ method: 'GET', url: '/api/work-items/progress', headers: HOST })).json() as
      { workItemId: number; status: string; segments: { status: string; state: string; total: number; ticked: number; skippedOpen: number }[] }[];
  const patch = (app: App, id: number, payload: object) =>
    app.inject({ method: 'PATCH', url: `/api/work-items/${id}`, headers: HOST, payload });

  it('reports counts, current Status and skipped markers, and excludes Awaiting Deploy while off', async () => {
    const app = await boot();
    const list = (await setList(app, 'Ready', [{ text: 'a' }, { text: 'b' }])).json().checklists.Ready as { id: string }[];
    await setList(app, 'In progress', [{ text: 'c' }, { text: 'd' }]);
    await setList(app, 'Awaiting Deploy', [{ text: 'e' }]);
    const wi = await create(app, 'Ready');
    await tick(app, wi.id, list[0]!.id);
    let p = (await progress(app)).find((x) => x.workItemId === wi.id)!;
    expect(p.status).toBe('Ready');
    expect(p.segments.map((s) => s.status)).toEqual(['Inbox', 'Specifying', 'Ready', 'In progress', 'In review', 'Testing', 'Done']);
    expect(p.segments.find((s) => s.status === 'Ready')).toMatchObject({ state: 'current', total: 2, ticked: 1, skippedOpen: 0 });
    expect(p.segments.find((s) => s.status === 'In progress')).toMatchObject({ state: 'future', total: 2, ticked: 0 });

    const res = await patch(app, wi.id, { status: 'In review', acknowledgedSkips: ['Ready', 'In progress'] });
    expect(res.statusCode).toBe(200);
    p = (await progress(app)).find((x) => x.workItemId === wi.id)!;
    expect(p.segments.find((s) => s.status === 'Ready')).toMatchObject({ state: 'past', skippedOpen: 1 });
    expect(p.segments.find((s) => s.status === 'In progress')).toMatchObject({ state: 'past', skippedOpen: 2 });
    await tick(app, wi.id, list[1]!.id);
    p = (await progress(app)).find((x) => x.workItemId === wi.id)!;
    expect(p.segments.find((s) => s.status === 'Ready')!.skippedOpen).toBe(0);
  });
});
