import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { OllamaClient } from './ollama.ts';
import { bootLinked, cleanupFixtures, fixture } from './gitfixture.ts';

afterAll(cleanupFixtures);
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

function fakeOllama() {
  const f: OllamaClient & { down: boolean } = {
    down: false,
    async generate() {
      if (f.down) throw new Error('ECONNREFUSED');
      return 'Built the greeting';
    },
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
  return { t, ollama, dash };
}

describe('Snapshots', () => {
  it('End freezes membership, grouping and descriptions into a Snapshot', async () => {
    const { t, dash } = await boot();
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In progress' });
    const live = await dash();
    expect(live.selected).toMatchObject({ kind: 'current', name: 'First' });
    expect(live.view.groups[0].items[0].frozen).toBeUndefined();

    const res = await t.call('POST', '/api/sprints/current/end');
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
    expect((await t.call('POST', '/api/sprints/current/end')).statusCode).toBe(200);
    const after = await dash();
    expect(after.view.groups[0].items[0].frozen.description).toEqual({ state: 'not_generated' });
  });

  it('lists the Current Sprint first, then Snapshots newest first, and defaults per the rules', async () => {
    const { t, dash } = await boot();
    expect((await dash()).selected.kind).toBe('current');
    const first = (await t.call('POST', '/api/sprints/current/end')).json();
    await t.call('POST', '/api/sprints', { name: 'Second' });
    const second = (await t.call('POST', '/api/sprints/current/end')).json();
    await t.call('POST', '/api/sprints', { name: 'Third' });
    const all = await dash();
    expect(all.options.map((o: { kind: string; name: string }) => `${o.kind}:${o.name}`)).toEqual(['current:Third', 'snapshot:Second', 'snapshot:First']);
    await t.call('POST', '/api/sprints/current/end');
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
    await t.call('POST', '/api/sprints/current/end');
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
