import { afterEach, describe, expect, it } from 'vitest';
import { fakeRunner, HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
async function boot() {
  const t = await testApp({ runner: fakeRunner() });
  close = () => t.app.close();
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    t.app.inject({ method, url, headers: HOST, payload });
  const item = (await call('POST', '/api/work-items', { key: 'K-1', title: 't' })).json();
  return { call, item, app: t.app };
}

describe('references: add and list', () => {
  it('lists empty, then in order of addition, trimming title and url', async () => {
    const { call, item } = await boot();
    const base = `/api/work-items/${item.id}/references`;
    expect((await call('GET', base)).json()).toEqual([]);
    const a = await call('POST', base, { title: '  Design  ', url: '  https://example.com/a ' });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ title: 'Design', url: 'https://example.com/a', workItemId: item.id });
    await call('POST', base, { title: 'Runbook', url: 'http://example.com/b' });
    expect((await call('GET', base)).json().map((r: { title: string }) => r.title)).toEqual(['Design', 'Runbook']);
  });

  it.each([
    [{ title: '', url: 'https://x.io' }, 'title'],
    [{ title: '   ', url: 'https://x.io' }, 'title'],
    [{ title: 'a'.repeat(201), url: 'https://x.io' }, 'title'],
    [{ url: 'https://x.io' }, 'title'],
    [{ title: 't', url: '' }, 'url'],
    [{ title: 't', url: `https://x.io/${'a'.repeat(2048)}` }, 'url'],
    [{ title: 't', url: 'javascript:alert(1)' }, 'url'],
    [{ title: 't', url: 'file:///etc/passwd' }, 'url'],
    [{ title: 't', url: 'not a url' }, 'url'],
  ])('rejects %j with a %s error', async (body, field) => {
    const { call, item } = await boot();
    const res = await call('POST', `/api/work-items/${item.id}/references`, body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_reference', field });
    expect((await call('GET', `/api/work-items/${item.id}/references`)).json()).toEqual([]);
  });

  it('rejects a duplicate url on the same Work Item but accepts it on another', async () => {
    const { call, item } = await boot();
    const other = (await call('POST', '/api/work-items', { key: 'K-2', title: 'u' })).json();
    const body = { title: 'Doc', url: 'https://example.com/doc' };
    await call('POST', `/api/work-items/${item.id}/references`, body);
    const dup = await call('POST', `/api/work-items/${item.id}/references`, { title: 'Again', url: ' https://example.com/doc ' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'duplicate_reference', field: 'url' });
    expect((await call('POST', `/api/work-items/${other.id}/references`, body)).statusCode).toBe(201);
  });

  it('404s for an unknown Work Item', async () => {
    const { call } = await boot();
    expect((await call('GET', '/api/work-items/999/references')).statusCode).toBe(404);
    expect((await call('POST', '/api/work-items/999/references', { title: 't', url: 'https://x.io' })).statusCode).toBe(404);
  });

  it('does not change last-activity', async () => {
    const { call, item } = await boot();
    await new Promise((r) => setTimeout(r, 5));
    await call('POST', `/api/work-items/${item.id}/references`, { title: 't', url: 'https://x.io' });
    const after = (await call('GET', `/api/work-items/${item.id}`)).json();
    expect(after.lastActivityAt).toBe(item.lastActivityAt);
  });

  it('still lists after the Work Item is archived', async () => {
    const { call, item, app } = await boot();
    const base = `/api/work-items/${item.id}/references`;
    await call('POST', base, { title: 't', url: 'https://x.io' });
    app.ctx.db.sqlite.prepare("update work_items set status = 'Archived' where id = ?").run(item.id);
    expect((await call('GET', base)).json()).toHaveLength(1);
  });

  it('is removed with the Work Item', async () => {
    const { call, item, app } = await boot();
    await call('POST', `/api/work-items/${item.id}/references`, { title: 't', url: 'https://x.io' });
    expect((await call('DELETE', `/api/work-items/${item.id}`)).statusCode).toBe(204);
    const left = app.ctx.db.sqlite.prepare('select count(*) c from "references"').get() as { c: number };
    expect(left.c).toBe(0);
  });
});

describe('references: remove', () => {
  it('removes one Reference, keeps the others in order, and 404s once gone', async () => {
    const { call, item } = await boot();
    const base = `/api/work-items/${item.id}/references`;
    for (const [i, n] of ['A', 'B', 'C'].entries()) await call('POST', base, { title: n, url: `https://x.io/${i}` });
    const list = (await call('GET', base)).json() as { id: number; title: string }[];
    const del = await call('DELETE', `/api/references/${list[1]!.id}`);
    expect(del.statusCode).toBe(204);
    expect((await call('GET', base)).json().map((r: { title: string }) => r.title)).toEqual(['A', 'C']);
    expect((await call('DELETE', `/api/references/${list[1]!.id}`)).statusCode).toBe(404);
    expect((await call('DELETE', '/api/references/9999')).statusCode).toBe(404);
  });

  it('does not change last-activity, and works on an archived Work Item', async () => {
    const { call, item, app } = await boot();
    const ref = (await call('POST', `/api/work-items/${item.id}/references`, { title: 't', url: 'https://x.io' })).json();
    app.ctx.db.sqlite.prepare("update work_items set status = 'Archived' where id = ?").run(item.id);
    await new Promise((r) => setTimeout(r, 5));
    expect((await call('DELETE', `/api/references/${ref.id}`)).statusCode).toBe(204);
    expect((await call('GET', `/api/work-items/${item.id}`)).json().lastActivityAt).toBe(item.lastActivityAt);
  });
});
