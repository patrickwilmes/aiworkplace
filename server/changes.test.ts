import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commit, getChanges, parsePorcelainZ, safeRelPath, stage, unstage } from './changes.ts';
import { bootLinked, cleanupFixtures, configureIdentity, fixture, git, rm, runner } from './gitfixture.ts';

afterAll(cleanupFixtures);

const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join('\n') + '\n';
/** A file long enough that edits at the top, middle and bottom become separate hunks. */
const BIG = lines(60);
const edited = (...at: number[]) => BIG.split('\n').map((l, i) => (at.includes(i + 1) ? `${l} EDITED` : l)).join('\n');

describe('helpers', () => {
  it('parses porcelain -z including renames, untracked and conflicts', () => {
    const out = ['M  staged.txt', ' M unstaged.txt', 'MM both.txt', '?? new.txt', 'R  new name.txt', 'old name.txt', 'UU conflict.txt', 'D  gone.txt', ''].join('\0');
    const f = parsePorcelainZ(out);
    expect(f.map((x) => [x.path, x.code, x.staged, x.unstaged])).toEqual([
      ['staged.txt', 'M.', true, false], ['unstaged.txt', '.M', false, true], ['both.txt', 'MM', true, true],
      ['new.txt', '??', false, false], ['new name.txt', 'R.', true, false], ['conflict.txt', 'UU', false, false], ['gone.txt', 'D.', true, false],
    ]);
    expect(f[3]).toMatchObject({ untracked: true });
    expect(f[4]).toMatchObject({ origPath: 'old name.txt' });
    expect(f[5]).toMatchObject({ conflicted: true });
  });

  it('only accepts paths inside the worktree', () => {
    for (const ok of ['a.txt', 'dir/b.txt', './c.txt', 'with space.txt', '-dash.txt']) expect(() => safeRelPath(ok)).not.toThrow();
    for (const bad of ['', '/etc/passwd', '../x', 'a/../../x', '.git/config', '.git', '..', 'x\0y']) expect(() => safeRelPath(bad)).toThrow();
  });
});

describe('changes list and diffs', () => {
  it('lists staged, unstaged, both, untracked, deleted and renamed files with the branch and HEAD', async () => {
    const f = await fixture({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' });
    fs.writeFileSync(path.join(f.wt, 'a.txt'), 'a2\n');
    await git(f.wt, 'add', 'a.txt'); // staged
    fs.writeFileSync(path.join(f.wt, 'b.txt'), 'b2\n'); // unstaged
    fs.writeFileSync(path.join(f.wt, 'c.txt'), 'c2\n');
    await git(f.wt, 'add', 'c.txt');
    fs.writeFileSync(path.join(f.wt, 'c.txt'), 'c3\n'); // both
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'n\n'); // untracked
    await git(f.wt, 'mv', 'd.txt', 'd renamed.txt'); // staged rename
    const { app, call, base } = await bootLinked(f);
    const res = (await call('GET', `${base}/changes`)).json();
    expect(res.branch).toBe('feat');
    expect(res.head).toMatchObject({ subject: 'initial', pushed: true });
    const by = Object.fromEntries(res.files.map((x: { path: string }) => [x.path, x]));
    expect(by['a.txt']).toMatchObject({ staged: true, unstaged: false });
    expect(by['b.txt']).toMatchObject({ staged: false, unstaged: true });
    expect(by['c.txt']).toMatchObject({ staged: true, unstaged: true });
    expect(by['new.txt']).toMatchObject({ untracked: true });
    expect(by['d renamed.txt']).toMatchObject({ staged: true, origPath: 'd.txt' });
    await app.close();
  });

  it('serves unstaged, staged and untracked diffs for a file', async () => {
    const f = await fixture({ 'c.txt': 'c\n' });
    fs.writeFileSync(path.join(f.wt, 'c.txt'), 'c2\n');
    await git(f.wt, 'add', 'c.txt');
    fs.writeFileSync(path.join(f.wt, 'c.txt'), 'c3\n');
    fs.writeFileSync(path.join(f.wt, 'u u.txt'), 'new\n');
    const { app, call, base } = await bootLinked(f);
    const text = (x: { lines: Array<{ type: string; text: string }> }) => x.lines.filter((l) => l.type !== 'ctx').map((l) => `${l.type}:${l.text}`);
    const staged = (await call('GET', `${base}/diff?path=c.txt&staged=1`)).json().file;
    expect(text(staged.hunks[0])).toEqual(['del:c', 'add:c2']);
    const unstaged = (await call('GET', `${base}/diff?path=c.txt`)).json().file;
    expect(text(unstaged.hunks[0])).toEqual(['del:c2', 'add:c3']);
    const untracked = (await call('GET', `${base}/diff?path=${encodeURIComponent('u u.txt')}&untracked=1`)).json().file;
    expect(untracked).toMatchObject({ status: 'added', additions: 1, path: 'u u.txt' });
    expect((await call('GET', `${base}/diff?path=../../etc/passwd`)).statusCode).toBe(400);
    expect((await call('GET', `${base}/diff?path=nothing-changed.txt`)).json().file).toBeNull();
    await app.close();
  });

  it('reports binary files without a text diff', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'img.bin'), Buffer.from([0, 1, 2, 0, 255, 0]));
    const { app, call, base } = await bootLinked(f);
    const file = (await call('GET', `${base}/diff?path=img.bin&untracked=1`)).json().file;
    expect(file).toMatchObject({ binary: true, hunks: [] });
    await app.close();
  });
});

describe('staging', () => {
  it('stages and unstages whole files: modified, new, deleted and renamed', async () => {
    const f = await fixture({ 'm.txt': 'm\n', 'del.txt': 'x\n', 'old.txt': 'same content here\nmore\nlines\n' });
    fs.writeFileSync(path.join(f.wt, 'm.txt'), 'm2\n');
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'n\n');
    fs.rmSync(path.join(f.wt, 'del.txt'));
    fs.renameSync(path.join(f.wt, 'old.txt'), path.join(f.wt, 'renamed.txt'));
    const { app, call, base } = await bootLinked(f);
    const state = async () => Object.fromEntries((await call('GET', `${base}/changes`)).json().files.map((x: { path: string; staged: boolean }) => [x.path, x.staged]));

    for (const p of ['m.txt', 'new.txt', 'del.txt']) {
      expect((await call('POST', `${base}/stage`, { path: p })).statusCode).toBe(200);
    }
    expect(await state()).toMatchObject({ 'm.txt': true, 'new.txt': true, 'del.txt': true });

    await call('POST', `${base}/unstage`, { path: 'm.txt' });
    await call('POST', `${base}/unstage`, { path: 'new.txt' });
    await call('POST', `${base}/unstage`, { path: 'del.txt' });
    expect(await state()).toMatchObject({ 'm.txt': false, 'new.txt': false, 'del.txt': false });

    // a rename is staged as one: old path deleted, new path added
    await call('POST', `${base}/stage`, { path: 'renamed.txt', origPath: 'old.txt' });
    const changes = (await call('GET', `${base}/changes`)).json().files;
    expect(changes.find((x: { path: string }) => x.path === 'renamed.txt')).toMatchObject({ staged: true, origPath: 'old.txt' });
    await app.close();
  });

  it('rejects path traversal and unknown bodies', async () => {
    const f = await fixture();
    const { app, call, base } = await bootLinked(f);
    expect((await call('POST', `${base}/stage`, { path: '../outside' })).statusCode).toBe(400);
    expect((await call('POST', `${base}/stage`, { path: '.git/config' })).statusCode).toBe(400);
    expect((await call('POST', `${base}/stage`, {})).statusCode).toBe(400);
    expect((await call('POST', `${base}/stage`, { path: 'f.txt', hunks: [] })).statusCode).toBe(400);
    await app.close();
  });

  it('stages exactly the chosen hunk and leaves the others unstaged, then unstages just that hunk', async () => {
    const f = await fixture({ 'big.txt': BIG });
    fs.writeFileSync(path.join(f.wt, 'big.txt'), edited(2, 30, 58));
    const { app, call, base } = await bootLinked(f);
    const hunks = (await call('GET', `${base}/diff?path=big.txt`)).json().file.hunks;
    expect(hunks).toHaveLength(3);

    const res = await call('POST', `${base}/stage`, { path: 'big.txt', hunks: [hunks[1].id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().files.find((x: { path: string }) => x.path === 'big.txt')).toMatchObject({ staged: true, unstaged: true });

    const cached = await git(f.wt, 'diff', '--cached');
    expect(cached).toContain('+line30 EDITED');
    expect(cached).not.toContain('line2 EDITED');
    expect(cached).not.toContain('line58 EDITED');
    const rest = await git(f.wt, 'diff');
    expect(rest).toContain('+line2 EDITED');
    expect(rest).toContain('+line58 EDITED');
    expect(rest).not.toContain('line30 EDITED');
    // the working tree file itself is untouched
    expect(fs.readFileSync(path.join(f.wt, 'big.txt'), 'utf8')).toBe(edited(2, 30, 58));

    // unstage that one hunk: everything is unstaged again
    const stagedHunks = (await call('GET', `${base}/diff?path=big.txt&staged=1`)).json().file.hunks;
    expect(stagedHunks).toHaveLength(1);
    await call('POST', `${base}/unstage`, { path: 'big.txt', hunks: [stagedHunks[0].id] });
    expect(await git(f.wt, 'diff', '--cached')).toBe('');
    expect((await call('GET', `${base}/diff?path=big.txt`)).json().file.hunks).toHaveLength(3);
    await app.close();
  });

  it('stages several hunks at once, and a file without a trailing newline', async () => {
    const f = await fixture({ 'big.txt': BIG, 'nonl.txt': 'a\nb\nc' });
    fs.writeFileSync(path.join(f.wt, 'big.txt'), edited(2, 30, 58));
    fs.writeFileSync(path.join(f.wt, 'nonl.txt'), 'a\nB\nc');
    const { app, call, base } = await bootLinked(f);
    const big = (await call('GET', `${base}/diff?path=big.txt`)).json().file.hunks;
    await call('POST', `${base}/stage`, { path: 'big.txt', hunks: [big[0].id, big[2].id] });
    const cached = await git(f.wt, 'diff', '--cached');
    expect(cached).toContain('line2 EDITED');
    expect(cached).toContain('line58 EDITED');
    expect(cached).not.toContain('line30 EDITED');

    const nonl = (await call('GET', `${base}/diff?path=nonl.txt`)).json().file.hunks;
    expect((await call('POST', `${base}/stage`, { path: 'nonl.txt', hunks: [nonl[0].id] })).statusCode).toBe(200);
    expect(await git(f.wt, 'diff')).not.toContain('nonl.txt');
    await app.close();
  });

  it('refuses stale hunk ids without touching the index', async () => {
    const f = await fixture({ 'big.txt': BIG });
    fs.writeFileSync(path.join(f.wt, 'big.txt'), edited(2, 30));
    const { app, call, base } = await bootLinked(f);
    const hunks = (await call('GET', `${base}/diff?path=big.txt`)).json().file.hunks;
    fs.writeFileSync(path.join(f.wt, 'big.txt'), edited(2, 31)); // changes underneath the viewer
    const res = await call('POST', `${base}/stage`, { path: 'big.txt', hunks: [hunks[1].id] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('stale_diff');
    expect(await git(f.wt, 'diff', '--cached')).toBe('');
    await app.close();
  });

  it('only allows whole-file staging for untracked and binary files', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'u.txt'), 'x\n');
    const { app, call, base } = await bootLinked(f);
    const res = await call('POST', `${base}/stage`, { path: 'u.txt', hunks: ['abc'] });
    expect(res.statusCode).toBe(409); // no unstaged tracked diff exists for it
    expect((await call('POST', `${base}/stage`, { path: 'u.txt' })).statusCode).toBe(200);
    await app.close();
  });

  it('unstages on a branch with no commits yet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-unborn-'));
    try {
      await git(dir, 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
      await stage(runner, dir, { path: 'a.txt' });
      expect((await getChanges(runner, dir)).files[0]).toMatchObject({ path: 'a.txt', staged: true });
      await unstage(runner, dir, { path: 'a.txt' });
      expect((await getChanges(runner, dir)).files[0]).toMatchObject({ path: 'a.txt', untracked: true, staged: false });
      expect((await getChanges(runner, dir))).toMatchObject({ branch: 'main', head: null });
    } finally {
      rm(dir);
    }
  });
});

describe('commit and amend', () => {
  it('commits staged changes with the exact message, leaving unstaged work alone', async () => {
    const f = await fixture({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    fs.writeFileSync(path.join(f.wt, 'a.txt'), 'a2\n');
    fs.writeFileSync(path.join(f.wt, 'b.txt'), 'b2\n');
    const { app, call, base, wi } = await bootLinked(f);
    await call('POST', `${base}/stage`, { path: 'a.txt' });
    const message = `Fix "quotes" & $(subshell) \`tick\`\n\n- starts with a dash\n--not-a-flag`;
    const before = (await call('GET', `/api/work-items/${wi.id}`)).json().lastActivityAt;
    await new Promise((r) => setTimeout(r, 5));
    const res = await call('POST', `${base}/commit`, { message });
    expect(res.statusCode).toBe(200);
    expect(await git(f.wt, 'log', '-1', '--format=%B')).toBe(message);
    expect(await git(f.wt, 'show', '--stat', '--format=', 'HEAD')).toContain('a.txt');
    expect(await git(f.wt, 'show', '--stat', '--format=', 'HEAD')).not.toContain('b.txt');
    expect(res.json().files.map((x: { path: string; unstaged: boolean }) => [x.path, x.unstaged])).toEqual([['b.txt', true]]);
    expect(res.json().head).toMatchObject({ subject: 'Fix "quotes" & $(subshell) `tick`', pushed: false });
    expect((await call('GET', `/api/work-items/${wi.id}`)).json().lastActivityAt).toBeGreaterThan(before);
    await app.close();
  });

  it('refuses an empty message or nothing staged, without creating a commit', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'f.txt'), 'changed\n');
    const { app, call, base } = await bootLinked(f);
    const head = await git(f.wt, 'rev-parse', 'HEAD');
    expect((await call('POST', `${base}/commit`, { message: 'x' })).json().error).toBe('nothing_staged');
    await call('POST', `${base}/stage`, { path: 'f.txt' });
    expect((await call('POST', `${base}/commit`, { message: '   ' })).json().error).toBe('empty_message');
    expect(await git(f.wt, 'rev-parse', 'HEAD')).toBe(head);
    await app.close();
  });

  it('surfaces a failing hook with git\'s own message', async () => {
    const f = await fixture();
    const hook = path.join(f.repo, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\necho "lint failed: no semicolons" >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(f.wt, 'f.txt'), 'changed\n');
    const { app, call, base } = await bootLinked(f);
    await call('POST', `${base}/stage`, { path: 'f.txt' });
    const res = await call('POST', `${base}/commit`, { message: 'try' });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('lint failed');
    await app.close();
  });

  it('amends: message only, adding staged changes, and refuses once the commit is pushed', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'one.txt'), '1\n');
    const { app, call, base } = await bootLinked(f);
    await call('POST', `${base}/stage`, { path: 'one.txt' });
    await call('POST', `${base}/commit`, { message: 'first draft' });
    const count = async () => Number(await git(f.wt, 'rev-list', '--count', 'origin/main..HEAD'));
    expect(await count()).toBe(1);

    expect((await call('POST', `${base}/commit`, { message: 'better title', amend: true })).statusCode).toBe(200);
    expect(await git(f.wt, 'log', '-1', '--format=%s')).toBe('better title');
    expect(await count()).toBe(1); // rewritten, not added

    fs.writeFileSync(path.join(f.wt, 'two.txt'), '2\n');
    await call('POST', `${base}/stage`, { path: 'two.txt' });
    expect((await call('POST', `${base}/commit`, { message: '', amend: true })).statusCode).toBe(200); // --no-edit
    expect(await git(f.wt, 'log', '-1', '--format=%s')).toBe('better title');
    expect(await git(f.wt, 'show', '--stat', '--format=', 'HEAD')).toContain('two.txt');
    expect(await count()).toBe(1);

    expect((await call('POST', `${base}/commit`, { message: '', amend: true })).json().error).toBe('nothing_to_amend');

    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const pushed = await call('POST', `${base}/commit`, { message: 'rewrite history', amend: true });
    expect(pushed.statusCode).toBe(409);
    expect(pushed.json().error).toBe('amend_pushed');
    expect(await git(f.wt, 'log', '-1', '--format=%s')).toBe('better title');
    await app.close();
  });

  it('commit() works directly on a branch with no commits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-unborn-'));
    try {
      await git(dir, 'init', '-q', '-b', 'main');
      await configureIdentity(dir);
      fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
      await stage(runner, dir, { path: 'a.txt' });
      await expect(commit(runner, dir, { message: 'x', amend: true })).rejects.toMatchObject({ code: 'nothing_to_amend' });
      await commit(runner, dir, { message: 'root', amend: false });
      expect(await git(dir, 'log', '-1', '--format=%s')).toBe('root');
    } finally {
      rm(dir);
    }
  });
});
