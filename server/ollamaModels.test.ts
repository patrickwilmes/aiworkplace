import { afterEach, describe, expect, it } from 'vitest';
import { OllamaUnreachableError, type OllamaClient } from './ollama.ts';
import { HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());

function fake() {
  const f: OllamaClient & { hosts: string[]; down: boolean } = {
    hosts: [], down: false,
    async generate() { return 'x'; },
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
