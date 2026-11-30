import { afterEach, describe, expect, it } from 'vitest';
import { createMemorySecretStore } from './secrets.ts';
import { fakeRunner, HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

const SECRET = 'github_pat_secret';
const ORIGIN = { 'git remote get-url origin': { stdout: 'git@github.com:me/aiworkplace.git\n' } };

interface Sent { url: string; method: string; headers: Record<string, string>; body: { title: string; body: string; labels: string[] } }

async function boot(o: { token?: boolean; respond?: () => Response | Promise<Response>; runner?: ReturnType<typeof fakeRunner> } = {}) {
  const sent: Sent[] = [];
  const t = await testApp({
    secrets: createMemorySecretStore(o.token === false ? {} : { 'feedback-token': SECRET }),
    runner: o.runner ?? fakeRunner(ORIGIN),
    feedbackFetch: async (url, init) => {
      sent.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
      return o.respond ? o.respond() : Response.json({ html_url: 'https://github.com/me/aiworkplace/issues/7', number: 7 }, { status: 201 });
    },
  });
  close = () => t.app.close();
  const post = (payload: unknown, remoteAddress?: string) =>
    t.app.inject({ method: 'POST', url: '/api/feedback', headers: HOST, payload: payload as object, remoteAddress });
  return { ...t, sent, post };
}

describe('feedback', () => {
  it('files a Bug with bug + ready-for-agent labels, verbatim title and a footer', async () => {
    const { post, sent } = await boot();
    const res = await post({ title: '  Crash on save ', description: '## Steps\n- click\n', bug: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ url: 'https://github.com/me/aiworkplace/issues/7', number: 7 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api.github.com/repos/me/aiworkplace/issues');
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(sent[0]!.body.title).toBe('Crash on save');
    expect(sent[0]!.body.labels).toEqual(['bug', 'ready-for-agent']);
    expect(sent[0]!.body.body.startsWith('## Steps\n- click\n\n')).toBe(true);
    expect(sent[0]!.body.body).toContain('in-app Feedback');
  });

  it('files a Feature Request with only needs-triage', async () => {
    const { post, sent } = await boot();
    await post({ title: 'Dark mode', description: 'Please', bug: false });
    expect(sent[0]!.body.labels).toEqual(['needs-triage']);
  });

  it('derives the repository from origin, whatever the remote style', async () => {
    const runner = fakeRunner({ 'git remote get-url origin': { stdout: 'https://github.com/acme/tool.git\n' } });
    const { post, sent } = await boot({ runner });
    await post({ title: 't', description: 'd', bug: false });
    expect(sent[0]!.url).toBe('https://api.github.com/repos/acme/tool/issues');
    expect(runner.calls).toContainEqual(['git', 'remote', 'get-url', 'origin']);
  });

  it('ignores any repo supplied in the request', async () => {
    const { post, sent } = await boot();
    await post({ title: 't', description: 'd', bug: false, repo: 'evil/repo' });
    expect(sent[0]!.url).toContain('/repos/me/aiworkplace/');
  });

  it.each([
    ['empty title', { title: '   ', description: 'd', bug: false }],
    ['long title', { title: 'x'.repeat(121), description: 'd', bug: false }],
    ['empty description', { title: 't', description: ' \n ', bug: false }],
    ['long description', { title: 't', description: 'x'.repeat(5001), bug: false }],
    ['missing bug flag', { title: 't', description: 'd' }],
  ])('rejects %s without calling GitHub', async (_n, payload) => {
    const { post, sent } = await boot();
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_feedback');
    expect(sent).toHaveLength(0);
  });

  it('accepts limits exactly', async () => {
    const { post } = await boot();
    const res = await post({ title: 'x'.repeat(120), description: 'x'.repeat(5000), bug: false });
    expect(res.statusCode).toBe(200);
  });

  it('reports a missing token', async () => {
    const { post, sent } = await boot({ token: false });
    const res = await post({ title: 't', description: 'd', bug: false });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('token_missing');
    expect(sent).toHaveLength(0);
  });

  it.each([401, 403])('maps GitHub %i to token_rejected', async (status) => {
    const { post } = await boot({ respond: () => new Response('{}', { status }) });
    const res = await post({ title: 't', description: 'd', bug: false });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'token_rejected', message: 'GitHub rejected the token, check it in Settings' });
  });

  it('maps GitHub 5xx and network failures to distinguishable errors', async () => {
    const a = await boot({ respond: () => new Response('{}', { status: 500 }) });
    const r1 = await a.post({ title: 't', description: 'd', bug: false });
    expect(r1.statusCode).toBe(502);
    expect(r1.json().error).toBe('github');
    await a.app.close();

    const b = await boot({ respond: () => { throw new Error('offline'); } });
    const r2 = await b.post({ title: 't', description: 'd', bug: false });
    expect(r2.statusCode).toBe(502);
    expect(r2.json().error).toBe('network');
  });

  it('fails clearly when origin is not a GitHub remote', async () => {
    const { post, sent } = await boot({ runner: fakeRunner({ 'git remote get-url origin': { stdout: 'https://gitlab.com/a/b.git' } }) });
    const res = await post({ title: 't', description: 'd', bug: false });
    expect(res.json().error).toBe('repo_unknown');
    expect(sent).toHaveLength(0);
  });

  it('only accepts loopback requests', async () => {
    const { post, sent } = await boot();
    const res = await post({ title: 't', description: 'd', bug: false }, '192.168.1.20');
    expect(res.statusCode).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it('exposes only whether a token is set, never the token', async () => {
    const { app } = await boot({ token: false });
    const get = async () => app.inject({ method: 'GET', url: '/api/settings', headers: HOST });
    expect((await get()).json().feedbackTokenSet).toBe(false);
    const put = await app.inject({ method: 'PUT', url: '/api/settings/feedback-token', headers: HOST, payload: { token: SECRET } });
    expect(put.body).not.toContain(SECRET);
    const after = await get();
    expect(after.json().feedbackTokenSet).toBe(true);
    expect(after.body).not.toContain(SECRET);
    const del = await app.inject({ method: 'DELETE', url: '/api/settings/feedback-token', headers: HOST });
    expect(del.json().feedbackTokenSet).toBe(false);
  });
});
