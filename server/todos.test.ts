import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeRunner, HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
async function boot(runner = fakeRunner()) {
  const t = await testApp({ runner });
  close = () => t.app.close();
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    t.app.inject({ method, url, headers: HOST, payload });
  const item = (await call('POST', '/api/work-items', { key: 'K-1', title: 't' })).json();
  return { call, item, runner, app: t.app };
}

describe('notes', () => {
  it('saves markdown notes and a spec path, bumping lastActivityAt', async () => {
    const { call, item } = await boot();
    await new Promise((r) => setTimeout(r, 5));
    const res = await call('PATCH', `/api/work-items/${item.id}`, { notesMd: '# Plan\n- [ ] x', specPath: '/tmp/spec.md' });
    expect(res.json()).toMatchObject({ notesMd: '# Plan\n- [ ] x', specPath: '/tmp/spec.md' });
    expect(res.json().lastActivityAt).toBeGreaterThan(item.lastActivityAt);
    const cleared = await call('PATCH', `/api/work-items/${item.id}`, { specPath: '' });
    expect(cleared.json().specPath).toBeNull();
    expect(cleared.json().notesMd).toBe('# Plan\n- [ ] x'); // untouched
  });
});

describe('to-dos', () => {
  it('adds, checks, edits and deletes, bumping lastActivityAt each time', async () => {
    const { call, item } = await boot();
    const get = async () => (await call('GET', `/api/work-items/${item.id}`)).json();
    let last = item.lastActivityAt;
    const bumped = async () => {
      const a = (await get()).lastActivityAt;
      expect(a).toBeGreaterThan(last);
      last = a;
    };
    await new Promise((r) => setTimeout(r, 3));
    const t = (await call('POST', `/api/work-items/${item.id}/todos`, { text: 'write tests' })).json();
    expect(t).toMatchObject({ text: 'write tests', done: false, order: 0 });
    await bumped();
    await new Promise((r) => setTimeout(r, 3));
    expect((await call('PATCH', `/api/todos/${t.id}`, { done: true })).json().done).toBe(true);
    await bumped();
    await new Promise((r) => setTimeout(r, 3));
    expect((await call('PATCH', `/api/todos/${t.id}`, { text: 'renamed' })).json().text).toBe('renamed');
    await bumped();
    await new Promise((r) => setTimeout(r, 3));
    expect((await call('DELETE', `/api/todos/${t.id}`)).statusCode).toBe(204);
    await bumped();
    expect((await call('GET', `/api/work-items/${item.id}/todos`)).json()).toEqual([]);
  });

  it('validates and 404s', async () => {
    const { call, item } = await boot();
    expect((await call('POST', `/api/work-items/${item.id}/todos`, { text: '  ' })).statusCode).toBe(400);
    expect((await call('POST', '/api/work-items/999/todos', { text: 'x' })).statusCode).toBe(404);
    expect((await call('PATCH', '/api/todos/999', { done: true })).statusCode).toBe(404);
    expect((await call('DELETE', '/api/todos/999')).statusCode).toBe(404);
  });

  it('reorders, and rejects an incomplete or foreign id list', async () => {
    const { call, item } = await boot();
    const ids: number[] = [];
    for (const text of ['a', 'b', 'c']) ids.push((await call('POST', `/api/work-items/${item.id}/todos`, { text })).json().id);
    const res = await call('PUT', `/api/work-items/${item.id}/todos/order`, { ids: [ids[2]!, ids[0]!, ids[1]!] });
    expect(res.json().map((t: { text: string }) => t.text)).toEqual(['c', 'a', 'b']);
    expect((await call('GET', `/api/work-items/${item.id}/todos`)).json().map((t: { text: string }) => t.text)).toEqual(['c', 'a', 'b']);
    expect((await call('PUT', `/api/work-items/${item.id}/todos/order`, { ids: [ids[0]!] })).statusCode).toBe(400);
    expect((await call('PUT', `/api/work-items/${item.id}/todos/order`, { ids: [ids[0]!, ids[0]!, ids[1]!] })).statusCode).toBe(400);
  });

  it('deletes to-dos with their Work Item', async () => {
    const { call, item, app } = await boot();
    await call('POST', `/api/work-items/${item.id}/todos`, { text: 'a' });
    await call('DELETE', `/api/work-items/${item.id}`);
    const n = app.ctx.db.sqlite.prepare('select count(*) n from todos').get() as { n: number };
    expect(n.n).toBe(0);
  });
});

describe('open spec', () => {
  it('opens an existing absolute path with `code` using an argv array', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-')), 'spec.md');
    fs.writeFileSync(file, '# spec');
    const runner = fakeRunner({ code: { exitCode: 0 } });
    const { call, item } = await boot(runner);
    await call('PATCH', `/api/work-items/${item.id}`, { specPath: file });
    expect((await call('POST', `/api/work-items/${item.id}/open-spec`)).statusCode).toBe(204);
    expect(runner.calls).toEqual([['code', '--', file]]);
  });

  it('refuses missing, relative, and unset paths without spawning anything', async () => {
    const runner = fakeRunner({ code: { exitCode: 0 } });
    const { call, item } = await boot(runner);
    expect((await call('POST', `/api/work-items/${item.id}/open-spec`)).json().error).toBe('no_spec');
    for (const p of ['/nope/missing.md', '--help', 'relative.md']) {
      await call('PATCH', `/api/work-items/${item.id}`, { specPath: p });
      expect((await call('POST', `/api/work-items/${item.id}/open-spec`)).json().error).toBe('spec_missing');
    }
    expect(runner.calls).toEqual([]);
  });

  it('reports a missing `code` CLI', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-')), 's.md');
    fs.writeFileSync(file, 'x');
    const { call, item } = await boot(fakeRunner()); // code not installed
    await call('PATCH', `/api/work-items/${item.id}`, { specPath: file });
    expect((await call('POST', `/api/work-items/${item.id}/open-spec`)).json().error).toBe('code_missing');
  });
});
