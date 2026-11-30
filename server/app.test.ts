import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';

const PORT = 4010;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeEach(async () => {
  app = await buildApp({ port: PORT, dbPath: ':memory:' });
});
afterEach(() => app.close());

const get = (headers: Record<string, string>, url = '/api/health') =>
  app.inject({ method: 'GET', url, headers });

describe('/api/health', () => {
  it('returns ok with the applied migration count', async () => {
    const res = await get({ host: `127.0.0.1:${PORT}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.db.schemaVersion).toBeGreaterThanOrEqual(1);
  });
});

describe('origin/host guard', () => {
  it('accepts localhost aliases and the app origin', async () => {
    for (const host of [`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]) {
      expect((await get({ host })).statusCode).toBe(200);
    }
    expect((await get({ host: `127.0.0.1:${PORT}`, origin: `http://localhost:${PORT}` })).statusCode).toBe(200);
  });

  it('rejects a foreign Host (DNS rebinding)', async () => {
    const res = await get({ host: 'evil.example.com' });
    expect(res.statusCode).toBe(403);
  });

  it('rejects a foreign port on Host', async () => {
    expect((await get({ host: '127.0.0.1:9999' })).statusCode).toBe(403);
  });

  it('rejects a foreign Origin', async () => {
    const res = await get({ host: `127.0.0.1:${PORT}`, origin: 'https://evil.example.com' });
    expect(res.statusCode).toBe(403);
  });

  it('also guards non-GET and unknown routes', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/anything',
      headers: { host: `127.0.0.1:${PORT}`, origin: 'https://evil.example.com' },
    });
    expect(res.statusCode).toBe(403);
  });
});
