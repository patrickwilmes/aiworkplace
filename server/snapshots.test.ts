import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { OllamaClient } from './ollama.ts';
import { bootLinked, cleanupFixtures, fixture, git } from './gitfixture.ts';

afterAll(cleanupFixtures);

type Caller = { call: (m: 'GET' | 'POST', u: string, p?: Record<string, unknown>) => Promise<{ statusCode: number; json: () => any }> };
async function endOf(t: Caller, extra: Record<string, unknown> = {}) {
  const plan = await t.call('GET', '/api/sprints/current/end-plan');
  return t.call('POST', '/api/sprints/current/end', { confirm: true, planHash: plan.statusCode === 200 ? plan.json().planHash : 'none', ...extra });
}
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

function fakeOllama() {
  const f: OllamaClient & { down: boolean } = {
    down: false,
    async generate() {
      if (f.down) throw new Error('ECONNREFUSED');
      return 'Built the greeting';
    },
    async listModels() { return []; },
    async pull() {},
  };
  return f;
}

async function boot() {
  const f = await fixture();
  const ollama = fakeOllama();
  const t = await bootLinked(f, { ollama });
  close = () => t.app.close();
  const s = (await t.call('GET', '/api/settings')).json();
  await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: true });
  await t.call('POST', '/api/sprints', { name: 'First' });
  await t.call('PUT', `/api/sprints/current/members/${t.wi.id}`);
  const dash = async (sprint?: string) => (await t.call('GET', sprint ? `/api/dashboard?sprint=${sprint}` : '/api/dashboard')).json();
  return { t, f, ollama, dash };
}

describe('Snapshots', () => {
  it('End freezes membership, grouping and descriptions into a Snapshot', async () => {
    const { t, dash } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In progress' });
    const live = await dash();
    expect(live.selected).toMatchObject({ kind: 'current', name: 'First' });
    expect(live.view.groups[0].items[0].frozen).toBeUndefined();

    const res = await endOf(t);
    expect(res.statusCode).toBe(200);
    const after = await dash();
    expect(after.options).toEqual([{ kind: 'snapshot', id: res.json().id, name: 'First' }]);
    expect(after.selected.kind).toBe('snapshot');
    const item = after.view.groups[0].items[0];
    expect(item).toMatchObject({ key: 'K-1', status: 'In progress' });
    expect(item.frozen.description).toMatchObject({ state: 'generated', text: 'Built the greeting' });
    expect(item.frozen.mergeRequests).toEqual([]);
  });

  it('a failed description does not block End and is marked not generated yet', async () => {
    const { t, ollama, dash } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In progress' });
    ollama.down = true;
    expect((await endOf(t)).statusCode).toBe(200);
    const after = await dash();
    expect(after.view.groups[0].items[0].frozen.description).toEqual({ state: 'not_generated' });
  });

  it('lists the Current Sprint first, then Snapshots newest first, and defaults per the rules', async () => {
    const { t, dash } = await boot();
    expect((await dash()).selected.kind).toBe('current');
    const first = (await endOf(t)).json();
    await t.call('POST', '/api/sprints', { name: 'Second' });
    const second = (await endOf(t)).json();
    await t.call('POST', '/api/sprints', { name: 'Third' });
    const all = await dash();
    expect(all.options.map((o: { kind: string; name: string }) => `${o.kind}:${o.name}`)).toEqual(['current:Third', 'snapshot:Second', 'snapshot:First']);
    await endOf(t);
    const idle = await dash();
    expect(idle.options[0].name).toBe('Third');
    expect(idle.selected.name).toBe('Third');
    expect((await dash(String(first.id))).view.sprint.name).toBe('First');
    expect((await dash(String(second.id))).selected.name).toBe('Second');
    expect((await t.call('GET', '/api/dashboard?sprint=999')).statusCode).toBe(404);
  });

  it('has no selection when there are no Sprints at all', async () => {
    const t = await bootLinked(await fixture());
    close = () => t.app.close();
    expect((await t.call('GET', '/api/dashboard')).json()).toEqual({ options: [], selected: null, view: null });
  });

  it('is unaffected by later changes and survives switching Sprint Review off and on', async () => {
    const { t, dash } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In progress' });
    await endOf(t);
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { title: 'renamed', status: 'In review' });
    const frozen = (await dash()).view.groups[0].items[0];
    expect(frozen).toMatchObject({ title: 'work', status: 'In progress' });
    const s = (await t.call('GET', '/api/settings')).json();
    const put = (on: boolean) => t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: on });
    await put(false);
    await put(true);
    expect((await dash()).view.groups[0].items[0]).toMatchObject({ title: 'work', status: 'In progress' });
  });
});

describe('Ending a Sprint archives every Done Work Item', () => {
  const get = async (t: Awaited<ReturnType<typeof boot>>['t'], id: number) => (await t.call('GET', `/api/work-items/${id}`)).json();

  it('archives a Done item that is outside the Sprint after the Snapshot, without changing membership', async () => {
    const { t, dash } = await boot();
    const outside = (await t.call('POST', '/api/work-items', { key: 'O-1', title: 'outside' })).json();
    await t.call('PATCH', `/api/work-items/${outside.id}`, { status: 'Done' });
    await endOf(t, { exclude: [outside.id] });
    await t.call('POST', '/api/sprints', { name: 'Second' });
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    const plan = (await t.call('GET', '/api/sprints/current/end-plan')).json();
    expect(plan.items.map((i: { key: string }) => i.key).sort()).toEqual(['K-1', 'O-1']);
    const res = await endOf(t);
    expect(res.statusCode).toBe(200);
    expect((await get(t, t.wi.id)).status).toBe('Archived');
    expect((await get(t, outside.id)).status).toBe('Archived');
    const after = await dash(String(res.json().id));
    expect(after.view.done.map((i: { key: string }) => i.key)).toEqual(['K-1']);
    expect(after.view.done[0].frozen.description.state).toBe('generated');
  });

  it('rejects a stale plan hash and changes nothing', async () => {
    const { t } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    const res = await t.call('POST', '/api/sprints/current/end', { confirm: true, planHash: 'stale' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('plan_changed');
    expect((await get(t, t.wi.id)).status).toBe('Done');
    expect((await t.call('GET', '/api/sprints/current')).json().active).not.toBeNull();
  });

  it('refuses End without a confirmation body', async () => {
    const { t } = await boot();
    expect((await t.call('POST', '/api/sprints/current/end')).statusCode).toBe(400);
  });

  it('a dirty worktree blocks End until unticked; the skipped item stays Done, appears in the Snapshot and is archived at the next End', async () => {
    const { t, f, dash } = await boot();
    fs.writeFileSync(path.join(f.wt, 'dirty.txt'), 'x\n');
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    const plan = (await t.call('GET', '/api/sprints/current/end-plan')).json();
    expect(plan.items[0].problems).toEqual([]);
    expect(plan.items[0].plan.links[0].dirtyCount).toBe(1);
    const second = await endOf(t, { exclude: [t.wi.id] });
    expect(second.statusCode).toBe(200);
    expect((await get(t, t.wi.id)).status).toBe('Done');
    expect((await dash()).view.done.map((i: { key: string }) => i.key)).toEqual(['K-1']);
    await t.call('POST', '/api/sprints', { name: 'Next' });
    expect((await endOf(t)).statusCode).toBe(200);
    expect((await get(t, t.wi.id)).status).toBe('Archived');
  });

  it('unpushed commits need allowUnpushed, otherwise nothing is changed', async () => {
    const { t, f } = await boot();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local only');
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    const plan = (await t.call('GET', '/api/sprints/current/end-plan')).json();
    expect(plan.items[0]).toMatchObject({ unpushedOnly: true });
    const refused = await endOf(t);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('cannot_archive');
    expect((await t.call('GET', '/api/sprints/current')).json().active).not.toBeNull();
    expect((await endOf(t, { allowUnpushed: true })).statusCode).toBe(200);
    expect((await get(t, t.wi.id)).status).toBe('Archived');
  });

  it('manual Archive is rejected while Sprint Review is on and available when it is off', async () => {
    const { t } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    const url = `/api/work-items/${t.wi.id}`;
    expect((await t.call('GET', `${url}/archive-plan`)).json().error).toBe('sprint_review_on');
    expect((await t.call('POST', `${url}/archive`, { confirm: true, planHash: 'x' })).json().error).toBe('sprint_review_on');
    await endOf(t, { exclude: [t.wi.id] });
    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: false });
    expect((await t.call('GET', `${url}/archive-plan`)).statusCode).toBe(200);
  });
});
