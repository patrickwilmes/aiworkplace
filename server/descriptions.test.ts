import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { OllamaClient, OllamaRequest } from './ollama.ts';
import { bootLinked, cleanupFixtures, fixture, git, runner } from './gitfixture.ts';

afterAll(cleanupFixtures);

type Caller = { call: (m: 'GET' | 'POST', u: string, p?: Record<string, unknown>) => Promise<{ statusCode: number; json: () => any }> };
async function endOf(t: Caller, extra: Record<string, unknown> = {}) {
  const plan = await t.call('GET', '/api/sprints/current/end-plan');
  return t.call('POST', '/api/sprints/current/end', { confirm: true, planHash: plan.statusCode === 200 ? plan.json().planHash : 'none', ...extra });
}
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

function fakeOllama(mode: 'ok' | 'timeout' | 'unavailable' = 'ok') {
  const f: OllamaClient & { mode: typeof mode; requests: OllamaRequest[] } = {
    mode,
    requests: [],
    async generate(req) {
      f.requests.push(req);
      if (f.mode === 'timeout') throw new Error('timed out');
      if (f.mode === 'unavailable') throw new Error('ECONNREFUSED');
      return `Canned description ${f.requests.length}`;
    },
    async listModels() { return []; },
    async pull() {},
  };
  return f;
}

async function boot(files?: Record<string, string>) {
  const f = await fixture(files);
  const ollama = fakeOllama();
  const t = await bootLinked(f, { ollama });
  close = () => t.app.close();
  const s = (await t.call('GET', '/api/settings')).json();
  await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, sprintReviewEnabled: true });
  await t.call('POST', '/api/sprints', {});
  const commit = async (file: string, content: string, msg: string, iso?: string) => {
    fs.writeFileSync(path.join(f.wt, file), content);
    await git(f.wt, 'add', '.');
    const r = await runner.run('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg], {
      cwd: f.wt, env: iso ? { ...process.env, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_DATE: iso } : process.env,
    });
    if (r.exitCode !== 0) throw new Error(r.stderr);
  };
  const generate = async () => (await t.call('POST', `/api/work-items/${t.wi.id}/description`)).json();
  return { f, t, ollama, commit, generate };
}

describe('Settings for Ollama', () => {
  it('defaults to localhost:11434 and can be changed', async () => {
    const { t } = await boot();
    const s = (await t.call('GET', '/api/settings')).json();
    expect(s.ollamaHost).toBe('localhost:11434');
    const res = await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, ollamaHost: 'gpu:1234', ollamaModel: 'qwen' });
    expect(res.json()).toMatchObject({ ollamaHost: 'gpu:1234', ollamaModel: 'qwen' });
  });
});

describe('Work Item description', () => {
  it('is "not generated yet" before generating, then stored and returned in the detail', async () => {
    const { t, commit, generate, ollama } = await boot();
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json().description).toEqual({ state: 'not_generated' });
    await commit('a.txt', 'hello\n', 'add greeting');
    const res = await generate();
    expect(res).toMatchObject({ state: 'generated', text: 'Canned description 1', truncated: false });
    expect(ollama.requests[0]!.prompt).toContain('add greeting');
    expect(ollama.requests[0]!.prompt).toContain('+hello');
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json().description).toMatchObject({ state: 'generated', text: 'Canned description 1' });
  });

  it('uses the configured host and model', async () => {
    const { t, generate, ollama } = await boot();
    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, ollamaHost: 'gpu:1234', ollamaModel: 'qwen' });
    await generate();
    expect(ollama.requests[0]).toMatchObject({ host: 'gpu:1234', model: 'qwen' });
  });

  it('regenerate replaces the stored text', async () => {
    const { t, generate } = await boot();
    await generate();
    await generate();
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json().description.text).toBe('Canned description 2');
  });

  it('only reads commits inside the Sprint window for an ordinary member', async () => {
    const { commit, generate, ollama } = await boot();
    await commit('ancient.txt', 'y\n', 'ancient', '2020-01-01T00:00:00Z');
    await commit('late.txt', 'x\n', 'in window');
    await generate();
    const prompt = ollama.requests[0]!.prompt;
    expect(prompt).toContain('in window');
    expect(prompt).not.toContain('ancient');
  });

  it('reads the whole branch against its base for an Explicit Member', async () => {
    const { f, t, commit, generate, ollama } = await boot();
    await commit('old.txt', 'x\n', 'before sprint', '2020-01-01T00:00:00Z');
    await git(f.repo, 'remote', 'set-head', 'origin', 'main');
    expect((await t.call('PUT', `/api/sprints/current/members/${t.wi.id}`)).statusCode).toBe(204);
    await generate();
    expect(ollama.requests[0]!.prompt).toContain('before sprint');
  });

  it('includes the spec when the Work Item has one', async () => {
    const { f, t, generate, ollama } = await boot();
    const spec = path.join(f.base, 'spec.md');
    fs.writeFileSync(spec, 'The widget must frobnicate.');
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { specPath: spec });
    await generate();
    expect(ollama.requests[0]!.prompt).toContain('The widget must frobnicate.');
  });

  it('drops lock files, cuts the biggest files and notes the truncation', async () => {
    const { commit, generate, ollama } = await boot();
    await commit('package-lock.json', 'LOCKDATA\n', 'bump');
    await commit('big.txt', `${'BIGLINE\n'.repeat(5000)}`, 'big');
    await commit('small.txt', 'SMALLDATA\n', 'small');
    const res = await generate();
    const prompt = ollama.requests[0]!.prompt;
    expect(prompt).not.toContain('LOCKDATA');
    expect(prompt).not.toContain('BIGLINE');
    expect(prompt).toContain('SMALLDATA');
    expect(res.truncated).toBe(true);
    expect(res.text).toContain('truncated');
  });

  it.each(['timeout', 'unavailable'] as const)('a %s gives a quiet note, never an error, and keeps an earlier description', async (mode) => {
    const { t, generate, ollama } = await boot();
    await generate();
    ollama.mode = mode;
    const res = await t.call('POST', `/api/work-items/${t.wi.id}/description`);
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('unavailable');
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json().description.state).toBe('generated');
  });

  it('can be generated later when it was never generated', async () => {
    const { t, generate, ollama } = await boot();
    ollama.mode = 'unavailable';
    expect((await generate()).state).toBe('unavailable');
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json().description.state).toBe('not_generated');
    ollama.mode = 'ok';
    expect((await generate()).state).toBe('generated');
  });

  it('is refused without an active Sprint', async () => {
    const { t } = await boot();
    await endOf(t);
    const res = await t.call('POST', `/api/work-items/${t.wi.id}/description`);
    expect(res.statusCode).toBe(409);
  });
});
