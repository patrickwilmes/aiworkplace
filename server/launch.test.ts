import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunner } from './exec.ts';
import { buildLaunch } from './launch.ts';
import { fakeRunner, HOST, testApp } from './testutil.ts';

const tpl = { launchTerminal: ['wezterm', 'start', '--cwd={path}'], launchClaude: ['wezterm', 'start', '--cwd', '{path}', '--', 'claude'] };

describe('buildLaunch', () => {
  it('substitutes {path} inside arguments only and keeps hostile paths as one argument', () => {
    const evil = "/tmp/a b/$(touch pwned); `x` 'q' \"d\"";
    expect(buildLaunch('terminal', tpl, evil)).toEqual(['wezterm', 'start', `--cwd=${evil}`]);
    expect(buildLaunch('claude', tpl, evil)).toEqual(['wezterm', 'start', '--cwd', evil, '--', 'claude']);
    expect(buildLaunch('vscode', tpl, evil)).toEqual(['code', '--', evil]);
  });
});

describe('real runner.launch', () => {
  it('starts a process without waiting for it, passes the argument verbatim, and never uses a shell', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-launch-'));
    const marker = path.join(dir, 'out with space.txt');
    const evil = `${dir}/x; touch ${path.join(dir, 'pwned')}`;
    const start = Date.now();
    // `sh -c 'printf %s "$1" > marker' _ <evil>` receives the hostile text as plain data.
    await createRunner().launch('sh', ['-c', 'printf %s "$1" > "$2"', '_', evil, marker]);
    for (let i = 0; i < 50 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 20));
    expect(fs.readFileSync(marker, 'utf8')).toBe(evil);
    expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
    expect(Date.now() - start).toBeLessThan(2000);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects when the program does not exist', async () => {
    await expect(createRunner().launch('definitely-not-a-program-xyz', [])).rejects.toMatchObject({ kind: 'spawn' });
  });
});

describe('POST /api/links/:id/open', () => {
  let close: (() => Promise<unknown>) | undefined;
  afterEach(async () => close?.());

  async function boot(runner = fakeRunner({ code: {}, wezterm: {} })) {
    const t = await testApp({ runner });
    close = () => t.app.close();
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
      t.app.inject({ method, url, headers: HOST, payload });
    const s = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, launchTerminal: tpl.launchTerminal, launchClaude: tpl.launchClaude });
    const wi = (await call('POST', '/api/work-items', { key: 'K-1', title: 't' })).json();
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw wt-'));
    // Insert a Link row directly: creating real worktrees is covered in worktrees.test.ts.
    const row = t.app.ctx.db.sqlite
      .prepare('insert into links (work_item_id, repo_path, branch, worktree_path, created_at) values (?,?,?,?,?) returning id')
      .get(wi.id, '/repo', 'b', wt, Date.now()) as { id: number };
    return { call, runner, wt, linkId: row.id, app: t.app };
  }

  it('launches each target with an argv array and the worktree as cwd', async () => {
    const { call, runner, wt, linkId } = await boot();
    for (const target of ['vscode', 'terminal', 'claude']) {
      expect((await call('POST', `/api/links/${linkId}/open`, { target })).statusCode).toBe(204);
    }
    expect(runner.launches).toEqual([
      { argv: ['code', '--', wt], cwd: wt },
      { argv: ['wezterm', 'start', `--cwd=${wt}`], cwd: wt },
      { argv: ['wezterm', 'start', '--cwd', wt, '--', 'claude'], cwd: wt },
    ]);
  });

  it('validates the target, 404s unknown links, and ignores any path in the request', async () => {
    const { call, runner, linkId } = await boot();
    expect((await call('POST', `/api/links/${linkId}/open`, { target: 'rm -rf' })).statusCode).toBe(400);
    expect((await call('POST', '/api/links/999/open', { target: 'vscode' })).statusCode).toBe(404);
    await call('POST', `/api/links/${linkId}/open`, { target: 'vscode', path: '/etc' });
    expect(runner.launches[0]!.argv).not.toContain('/etc');
  });

  it('refuses a vanished worktree and explains a missing program', async () => {
    const { call, wt, linkId } = await boot(fakeRunner({ wezterm: {} })); // `code` not installed
    const noCode = await call('POST', `/api/links/${linkId}/open`, { target: 'vscode' });
    expect(noCode.statusCode).toBe(503);
    expect(noCode.json().message).toMatch(/Install the `code` command/);
    fs.rmSync(wt, { recursive: true });
    const gone = await call('POST', `/api/links/${linkId}/open`, { target: 'terminal' });
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toBe('worktree_missing');
  });

  it('rejects a launch template whose program contains {path}', async () => {
    const { call } = await boot();
    const s = (await call('GET', '/api/settings')).json();
    const res = await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, launchTerminal: ['{path}/evil'] });
    expect(res.statusCode).toBe(400);
  });
});
