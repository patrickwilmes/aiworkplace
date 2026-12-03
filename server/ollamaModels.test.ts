import { afterEach, describe, expect, it } from 'vitest';
import { OllamaUnreachableError, type OllamaClient } from './ollama.ts';
import type { SseEvent } from '../shared/schemas.ts';
import { HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

function fake() {
  const f: OllamaClient & { hosts: string[]; down: boolean } = {
    hosts: [], down: false,
    async generate() { return 'x'; },
    async pull() {},
    async listModels(host) {
      f.hosts.push(host);
      if (f.down) throw new OllamaUnreachableError('connect ECONNREFUSED 127.0.0.1:11434');
      return ['qwen2.5-coder:7b', 'llama3.2'];
    },
  };
  return f;
}
const boot = async () => {
  const ollama = fake();
  const t = await testApp({ ollama });
  close = () => t.app.close();
  return { app: t.app, ollama };
};

describe('GET /api/ollama/models', () => {
  it('returns installed models sorted and falls back to the saved host', async () => {
    const { app, ollama } = await boot();
    const res = await app.inject({ method: 'GET', url: '/api/ollama/models', headers: HOST });
    expect(res.json()).toEqual({ models: ['llama3.2', 'qwen2.5-coder:7b'] });
    expect(ollama.hosts).toEqual(['localhost:11434']);
  });
  it('uses the host query parameter', async () => {
    const { app, ollama } = await boot();
    await app.inject({ method: 'GET', url: '/api/ollama/models?host=gpu:1234', headers: HOST });
    expect(ollama.hosts).toEqual(['gpu:1234']);
  });
  it('gives a readable error when Ollama is unreachable', async () => {
    const { app, ollama } = await boot();
    ollama.down = true;
    const res = await app.inject({ method: 'GET', url: '/api/ollama/models', headers: HOST });
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toContain('ECONNREFUSED');
  });
  it('still saves settings with a model that is not installed', async () => {
    const { app } = await boot();
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    const res = await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...s, jiraTokenSet: undefined, feedbackTokenSet: undefined, ollamaModel: 'not-there' } });
    expect(res.json().ollamaModel).toBe('not-there');
  });
});

describe('Ollama pull', () => {
  const bootPull = async (mode: 'ok' | 'error' | 'slow') => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hosts: string[] = [];
    const ollama: OllamaClient = {
      async generate() { return 'x'; },
      async listModels() { return []; },
      async pull(host, _model, onProgress) {
        hosts.push(host);
        onProgress({ completed: 25, total: 100 });
        if (mode === 'slow') await gate;
        if (mode === 'error') throw new Error('pull model manifest: file does not exist');
      },
    };
    const t = await testApp({ ollama });
    close = () => t.app.close();
    const post = (payload: Record<string, unknown>) => t.app.inject({ method: 'POST', url: '/api/ollama/pull', headers: HOST, payload });
    const status = async () => (await t.app.inject({ method: 'GET', url: '/api/ollama/pull', headers: HOST })).json();
    const events: SseEvent[] = [];
    t.app.ctx.hub.subscribe((e) => events.push(e));
    return { post, status, release, hosts, events };
  };
  const settle = () => new Promise((r) => setTimeout(r, 10));

  it('starts at once, shows progress, then the finished result', async () => {
    const { post, status, release, hosts } = await bootPull('slow');
    const res = await post({ host: 'gpu:1', model: 'qwen2.5-coder:7b' });
    expect(res.statusCode).toBe(202);
    expect(await status()).toMatchObject({ pull: { model: 'qwen2.5-coder:7b', host: 'gpu:1', completed: 25, total: 100 }, finished: null });
    release();
    await settle();
    const done = await status();
    expect(done.pull).toBeNull();
    expect(done.finished).toMatchObject({ model: 'qwen2.5-coder:7b', ok: true });
    expect(done.finished.id).toBeTruthy();
    expect(hosts).toEqual(['gpu:1']);
  });
  it('rejects a second pull while one runs and an empty name', async () => {
    const { post } = await bootPull('slow');
    expect((await post({ model: '  ' })).statusCode).toBe(400);
    await post({ model: 'a' });
    expect((await post({ model: 'b' })).statusCode).toBe(409);
  });
  it('records a failed pull with Ollama’s message', async () => {
    const { post, status } = await bootPull('error');
    await post({ model: 'typo' });
    await settle();
    expect((await status()).finished).toMatchObject({ model: 'typo', ok: false, error: 'pull model manifest: file does not exist' });
  });
  it('publishes ollama-pull-finished once with the stable id on success', async () => {
    const { post, status, events } = await bootPull('ok');
    await post({ model: 'qwen2.5-coder:7b' });
    await settle();
    const finished = events.filter((e) => e.type === 'ollama-pull-finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]!.data).toEqual({ id: (await status()).finished.id, model: 'qwen2.5-coder:7b', ok: true });
  });
  it('publishes ok: false with Ollama’s message on failure', async () => {
    const { post, events } = await bootPull('error');
    await post({ model: 'typo' });
    await settle();
    const finished = events.filter((e) => e.type === 'ollama-pull-finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]!.data).toMatchObject({ model: 'typo', ok: false, error: 'pull model manifest: file does not exist' });
  });
});
