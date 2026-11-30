import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createKeychainStore } from './secrets.ts';
import { fakeForge, fakeRunner, HOST, testApp } from './testutil.ts';

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => close?.());
const boot = async (o: Parameters<typeof testApp>[0] = {}) => {
  const t = await testApp(o);
  close = () => t.app.close();
  return t;
};

describe('settings', () => {
  it('returns defaults, including staleness 3 and the default JQL', async () => {
    const { app } = await boot();
    const body = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(body.stalenessDays).toBe(3);
    expect(body.jiraJql).toContain('currentUser()');
    expect(body.jiraTokenSet).toBe(false);
  });

  it('persists to config.json and survives a reload', async () => {
    const { app, configPath } = await boot();
    const current = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    const settings = { ...current, jiraTokenSet: undefined };
    const res = await app.inject({
      method: 'PUT', url: '/api/settings', headers: HOST,
      payload: { ...settings, projectsRoot: '/tmp/work', gitlabHosts: ['git.corp.example'], stalenessDays: 5 },
    });
    expect(res.statusCode).toBe(200);
    const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(onDisk.projectsRoot).toBe('/tmp/work');
    expect(onDisk.gitlabHosts).toEqual(['git.corp.example']);
    const again = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(again.stalenessDays).toBe(5);
  });

  it('rejects invalid settings with a message', async () => {
    const { app } = await boot();
    const res = await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { projectsRoot: '' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_settings');
  });

  it('survives a corrupt config file by falling back to defaults', async () => {
    const { app, configPath } = await boot();
    fs.writeFileSync(configPath, '{not json');
    const body = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(body.stalenessDays).toBe(3);
  });
});

describe('jira token', () => {
  const SECRET = 'super-secret-token-123';

  it('is stored in the secret store only: never in config.json, never echoed', async () => {
    const { app, configPath } = await boot();
    const put = await app.inject({ method: 'PUT', url: '/api/settings/jira-token', headers: HOST, payload: { token: SECRET } });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(SECRET);
    expect(put.json().jiraTokenSet).toBe(true);

    const get = await app.inject({ method: 'GET', url: '/api/settings', headers: HOST });
    expect(get.body).not.toContain(SECRET);

    // Saving settings must not write a token to disk either.
    const settings = { ...get.json(), jiraTokenSet: undefined };
    await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: settings });
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain(SECRET);

    const del = await app.inject({ method: 'DELETE', url: '/api/settings/jira-token', headers: HOST });
    expect(del.json().jiraTokenSet).toBe(false);
  });

  it('goes through the macOS `security` CLI', async () => {
    const runner = fakeRunner({ security: { exitCode: 0, stdout: SECRET + '\n' } });
    const store = createKeychainStore(runner);
    await store.set('jira-token', SECRET);
    expect(runner.calls[0]).toEqual(expect.arrayContaining(['security', 'add-generic-password', '-U']));
    expect(await store.get('jira-token')).toBe(SECRET);
    expect(await store.has('jira-token')).toBe(true);
  });

  it('reports missing when the keychain item is absent', async () => {
    const store = createKeychainStore(fakeRunner({ security: { exitCode: 44 } }));
    expect(await store.has('jira-token')).toBe(false);
    expect(await store.get('jira-token')).toBeNull();
  });
});

describe('feedback token', () => {
  const SECRET = 'github_pat_feedback_secret_456';

  it('reports configured / not configured and never leaks the token', async () => {
    const { app, configPath } = await boot();
    const status = async () => app.inject({ method: 'GET', url: '/api/feedback/status', headers: HOST });
    expect((await status()).json()).toEqual({ configured: false });

    const put = await app.inject({ method: 'PUT', url: '/api/settings/feedback-token', headers: HOST, payload: { token: SECRET } });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(SECRET);
    expect(put.json().feedbackTokenSet).toBe(true);
    expect(put.json().jiraTokenSet).toBe(false);

    const after = await status();
    expect(after.json()).toEqual({ configured: true });
    expect(after.body).not.toContain(SECRET);
    const settings = await app.inject({ method: 'GET', url: '/api/settings', headers: HOST });
    expect(settings.body).not.toContain(SECRET);
    expect(settings.json().feedbackTokenSet).toBe(true);
    const setup = await app.inject({ method: 'GET', url: '/api/setup', headers: HOST });
    expect(setup.body).not.toContain(SECRET);
    await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...(settings.json() as object), jiraTokenSet: undefined } });
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain(SECRET);

    const del = await app.inject({ method: 'DELETE', url: '/api/settings/feedback-token', headers: HOST });
    expect(del.json().feedbackTokenSet).toBe(false);
    expect((await status()).json()).toEqual({ configured: false });
  });

  it('is stored separately from the Jira token and rejects an empty token', async () => {
    const { app } = await boot();
    await app.inject({ method: 'PUT', url: '/api/settings/jira-token', headers: HOST, payload: { token: 'j' } });
    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    expect(s).toMatchObject({ jiraTokenSet: true, feedbackTokenSet: false });
    const bad = await app.inject({ method: 'PUT', url: '/api/settings/feedback-token', headers: HOST, payload: { token: '' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('setup health', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const find = (xs: any[], k: string) => xs.find((x) => x.id === k || x.feature === k);

  it('shows a missing tool and disables only its dependent features', async () => {
    const { app } = await boot({
      runner: fakeRunner({ 'git --version': { stdout: 'git version 2.45\n' } }), // `code` missing
      glab: fakeForge('glab', null),
      gh: fakeForge('gh', 'gh version 2.0'),
    });
    const body = (await app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();

    expect(find(body.tools, 'code').installed).toBe(false);
    expect(find(body.tools, 'code').fix).toMatch(/PATH/);
    expect(find(body.tools, 'glab').fix).toMatch(/brew install glab/);

    expect(find(body.features, 'vscode')).toMatchObject({ available: false });
    expect(find(body.features, 'vscode').reason).toMatch(/Open in VS Code/);
    expect(find(body.features, 'gitlab').available).toBe(false);
    // Unrelated features stay on.
    expect(find(body.features, 'git').available).toBe(true);
    expect(find(body.features, 'github').available).toBe(true);
  });

  it('flags an unauthenticated forge CLI with login instructions', async () => {
    const { app } = await boot({
      runner: fakeRunner({ 'git --version': { stdout: 'git version 2.45' }, 'code --version': { stdout: '1.9\n' } }),
      gh: fakeForge('gh', 'gh version 2.0', { ok: false, detail: 'not logged in' }),
    });
    const body = (await app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();
    expect(find(body.tools, 'gh').auth.ok).toBe(false);
    expect(find(body.tools, 'gh').fix).toMatch(/gh auth login/);
    expect(find(body.features, 'github').reason).toMatch(/logged in/);
    expect(find(body.features, 'gitlab').available).toBe(true);
  });

  it('explains Jira gating: host, then token', async () => {
    const { app } = await boot();
    let body = (await app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();
    expect(find(body.features, 'jira').reason).toMatch(/host/);

    const s = (await app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    const settings = { ...s, jiraTokenSet: undefined };
    await app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...settings, jiraHost: 'jira.example.com' } });
    body = (await app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();
    expect(find(body.features, 'jira').reason).toMatch(/token/);

    await app.inject({ method: 'PUT', url: '/api/settings/jira-token', headers: HOST, payload: { token: 'x' } });
    body = (await app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();
    expect(find(body.features, 'jira').available).toBe(true);
  });
});
