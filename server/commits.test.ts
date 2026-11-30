import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bootLinked, cleanupFixtures, fixture, git } from './gitfixture.ts';

afterAll(cleanupFixtures);

describe('commit log (relative to base)', () => {
  it('lists only the branch commits, newest first, flagging unpushed ones', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'a.txt'), 'a\n');
    await git(f.wt, 'add', '.');
    await git(f.wt, 'commit', '-q', '-m', 'add a');
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local only');
    const { app, call, base } = await bootLinked(f);

    const log = (await call('GET', `${base}/commits`)).json();
    expect(log.base).toBe('origin/main');
    expect(log.truncated).toBe(false);
    expect(log.commits.map((c: { subject: string }) => c.subject)).toEqual(['local only', 'add a']); // not "initial"
    expect(log.commits.map((c: { unpushed: boolean }) => c.unpushed)).toEqual([true, false]);
    expect(log.commits[0]).toMatchObject({ author: 'Tester', shortSha: expect.stringMatching(/^[0-9a-f]{8}$/) });
    await app.close();
  });

  it('is empty for a fresh branch', async () => {
    const f = await fixture();
    const { app, call, base } = await bootLinked(f);
    expect((await call('GET', `${base}/commits`)).json().commits).toEqual([]);
    await app.close();
  });

  it('truncates very long histories', async () => {
    const f = await fixture();
    for (let i = 0; i < 205; i++) await git(f.wt, 'commit', '-q', '--allow-empty', '-m', `c${i}`);
    const { app, call, base } = await bootLinked(f);
    const log = (await call('GET', `${base}/commits`)).json();
    expect(log.commits).toHaveLength(200);
    expect(log.truncated).toBe(true);
    await app.close();
  }, 60_000);
});

describe('commit detail', () => {
  it('returns message body, files and hunks for a commit', async () => {
    const f = await fixture({ 'f.txt': 'one\ntwo\nthree\n' });
    fs.writeFileSync(path.join(f.wt, 'f.txt'), 'one\nTWO\nthree\n');
    fs.writeFileSync(path.join(f.wt, 'new file.txt'), 'hello\n');
    await git(f.wt, 'add', '.');
    await git(f.wt, 'commit', '-q', '-m', 'change things', '-m', 'Longer explanation\nwith two lines.');
    const { app, call, base } = await bootLinked(f);
    const [c] = (await call('GET', `${base}/commits`)).json().commits;
    const d = (await call('GET', `${base}/commits/${c.sha}`)).json();
    expect(d).toMatchObject({ subject: 'change things', body: 'Longer explanation\nwith two lines.', author: 'Tester', unpushed: true });
    const byPath = Object.fromEntries(d.files.map((x: { path: string }) => [x.path, x]));
    expect(byPath['f.txt']).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    expect(byPath['f.txt'].hunks[0].lines.map((l: { type: string; text: string }) => `${l.type}:${l.text}`)).toEqual(['ctx:one', 'del:two', 'add:TWO', 'ctx:three']);
    expect(byPath['new file.txt']).toMatchObject({ status: 'added', additions: 1 });
    // abbreviated ids work too
    expect((await call('GET', `${base}/commits/${c.shortSha}`)).json().sha).toBe(c.sha);
    await app.close();
  });

  it('shows a root commit and a merge commit against its first parent', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'feat side');
    await git(f.seed, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(f.seed, 'main.txt'), 'm\n');
    await git(f.seed, 'add', '.');
    await git(f.seed, 'commit', '-q', '-m', 'main side');
    await git(f.seed, 'push', '-q', f.origin, 'main');
    await git(f.repo, 'fetch', '-q', 'origin');
    await git(f.wt, 'merge', '-q', '--no-edit', 'origin/main');
    const { app, call, base } = await bootLinked(f);
    const merge = (await call('GET', `${base}/commits`)).json().commits[0];
    const d = (await call('GET', `${base}/commits/${merge.sha}`)).json();
    expect(d.files.map((x: { path: string }) => x.path)).toEqual(['main.txt']);
    const root = (await git(f.wt, 'rev-list', '--max-parents=0', 'HEAD')).split('\n')[0]!;
    const rd = (await call('GET', `${base}/commits/${root}`)).json();
    expect(rd.subject).toBe('initial');
    expect(rd.files.map((x: { path: string }) => x.path)).toEqual(['f.txt']);
    await app.close();
  });

  it('rejects malformed and unknown ids and never treats input as an option', async () => {
    const f = await fixture();
    const { app, call, base } = await bootLinked(f);
    expect((await call('GET', `${base}/commits/--output=x`)).statusCode).toBe(400);
    expect((await call('GET', `${base}/commits/zzzzzzz`)).statusCode).toBe(400);
    expect((await call('GET', `${base}/commits/${'a'.repeat(40)}`)).statusCode).toBe(404);
    expect((await call('GET', '/api/links/999/commits')).statusCode).toBe(404);
    await app.close();
  });

  it('reports a vanished worktree instead of crashing', async () => {
    const f = await fixture();
    const { app, call, base } = await bootLinked(f);
    fs.rmSync(f.wt, { recursive: true, force: true });
    const res = await call('GET', `${base}/commits`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('worktree_missing');
    await app.close();
  });
});
