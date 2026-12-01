import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Runner } from './exec.ts';
import { bootLinked, cleanupFixtures, fixture, git, rm, type Fixture } from './gitfixture.ts';

afterAll(cleanupFixtures);

async function bootDone(...args: Parameters<typeof bootLinked>) {
  const t = await bootLinked(...args);
  await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
  return t;
}
type Booted = Awaited<ReturnType<typeof bootLinked>>;

/** A worktree with every kind of uncommitted state: staged, unstaged, untracked text and binary, plus ignored files. */
async function dirty(f: Fixture) {
  fs.writeFileSync(path.join(f.repo, '.gitignore'), 'node_modules/\n.env\n'); // ignore rules must exist in the worktree
  fs.writeFileSync(path.join(f.wt, '.gitignore'), 'node_modules/\n.env\n');
  await git(f.wt, 'add', '.gitignore');
  await git(f.wt, 'commit', '-q', '-m', 'ignore rules');
  fs.writeFileSync(path.join(f.wt, 'f.txt'), 'edited\n');
  fs.writeFileSync(path.join(f.wt, 'staged.txt'), 'staged\n');
  await git(f.wt, 'add', 'staged.txt');
  fs.writeFileSync(path.join(f.wt, 'untracked file.txt'), 'untracked\n');
  fs.writeFileSync(path.join(f.wt, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 254]));
  fs.mkdirSync(path.join(f.wt, 'node_modules'));
  fs.writeFileSync(path.join(f.wt, 'node_modules', 'x.js'), 'x');
  fs.writeFileSync(path.join(f.wt, '.env'), 'SECRET=1\n');
}

const planOf = async (t: Booted) => (await t.call('GET', `/api/work-items/${t.wi.id}/archive-plan`)).json();
const archive = (t: Booted, plan: { planHash: string }, extra: Record<string, unknown> = {}) =>
  t.call('POST', `/api/work-items/${t.wi.id}/archive`, { confirm: true, planHash: plan.planHash, ...extra });
const remoteBranches = async (f: Fixture) => (await git(f.origin, 'branch', '--list')).split('\n').map((s) => s.replace(/^[* ]+/, ''));
const archivedFiles = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

describe('archive plan (the confirmation screen)', () => {
  it('lists exactly what will happen, including what is lost', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local work');
    await dirty(f);
    const t = await bootDone(f);
    const plan = await planOf(t);
    expect(plan.workItemKey).toBe('K-1');
    expect(plan.archiveDir).toBe(path.join(t.archiveRoot, 'K-1'));
    expect(plan.needsUnpushedOverride).toBe(true);
    const l = plan.links[0];
    expect(l).toMatchObject({ kind: 'worktree', repoName: 'app', branch: 'feat', worktreePath: f.wt, unpushedCount: 2, problems: [] });
    expect(l.dirtyFiles.map((x: { path: string }) => x.path).sort()).toEqual(['blob.bin', 'f.txt', 'staged.txt', 'untracked file.txt']);
    expect(l.ignoredEntries.sort()).toEqual(['.env', 'node_modules/']);
    expect(l.unpushedCommits.join('\n')).toContain('local work');
    expect(l.steps.join('\n')).toMatch(/Save 4 uncommitted changes/);
    expect(l.steps.join('\n')).toMatch(/Remove the worktree/);
    expect(plan.notes.join('\n')).toMatch(/NOT saved/);
    expect(plan.notes.join('\n')).toMatch(/Remote branches are never deleted/);
    expect(fs.existsSync(t.archiveRoot)).toBe(false); // planning writes nothing
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();
  });

  it('is stable until something changes, then the plan hash changes', async () => {
    const f = await fixture();
    const t = await bootDone(f);
    const a = await planOf(t);
    expect((await planOf(t)).planHash).toBe(a.planHash);
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'x');
    expect((await planOf(t)).planHash).not.toBe(a.planHash);
    await t.app.close();
  });
});

describe('archive: confirmation and refusals leave everything untouched', () => {
  const untouched = async (f: Fixture, t: Booted) => {
    expect(fs.existsSync(f.wt)).toBe(true);
    expect(fs.existsSync(t.archiveRoot) ? fs.readdirSync(t.archiveRoot) : []).toEqual([]);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Done');
  };

  it('requires an explicit confirm and the plan hash', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootDone(f);
    const plan = await planOf(t);
    for (const body of [{}, { planHash: plan.planHash }, { confirm: false, planHash: plan.planHash }, { confirm: 'yes', planHash: plan.planHash }, { confirm: true }]) {
      const res = await t.call('POST', `/api/work-items/${t.wi.id}/archive`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error).toBe('confirmation_required');
    }
    await untouched(f, t);
    await t.app.close();
  });

  it('refuses when the state changed since the plan was shown', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootDone(f);
    const plan = await planOf(t);
    fs.writeFileSync(path.join(f.wt, 'late-edit.txt'), 'oops'); // user keeps working after opening the screen
    const res = await archive(t, plan);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('plan_changed');
    await untouched(f, t);
    expect(fs.existsSync(path.join(f.wt, 'late-edit.txt'))).toBe(true);
    await t.app.close();
  });

  it('blocks on unpushed commits unless explicitly overridden', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'only local');
    const t = await bootDone(f);
    const plan = await planOf(t);
    const blocked = await archive(t, plan);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('unpushed_commits');
    expect(blocked.json().message).toContain('app: 1');
    expect((await archive(t, plan, { allowUnpushed: false })).json().error).toBe('unpushed_commits');
    await untouched(f, t);
    await t.app.close();
  });

  it('never removes a main checkout or a locked worktree', async () => {
    const f = await fixture();
    const t = await bootDone(f);
    // Forge a Link that points at the main checkout (the API refuses to create one).
    t.app.ctx.db.sqlite.prepare('insert into links (work_item_id, repo_path, branch, worktree_path, created_at) values (?,?,?,?,?)')
      .run(t.wi.id, f.repo, 'main', f.repo, Date.now());
    let plan = await planOf(t);
    expect(plan.blockers.join('\n')).toMatch(/main checkout/);
    let res = await archive(t, plan, { allowUnpushed: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('cannot_archive');
    expect(fs.existsSync(path.join(f.repo, '.git'))).toBe(true);
    expect(fs.existsSync(f.wt)).toBe(true);

    t.app.ctx.db.sqlite.prepare('delete from links where worktree_path = ?').run(f.repo);
    await git(f.repo, 'worktree', 'lock', f.wt);
    plan = await planOf(t);
    expect(plan.blockers.join('\n')).toMatch(/locked/);
    res = await archive(t, plan, { allowUnpushed: true });
    expect(res.json().error).toBe('cannot_archive');
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();
  });
});

describe('archive: the happy path', () => {
  it('saves a patch that restores every uncommitted change, removes the worktree, keeps the branch, and archives the item', async () => {
    const f = await fixture();
    await dirty(f);
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat').catch(() => undefined);
    const t = await bootDone(f);
    // push after the ignore-rules commit so nothing is unpushed
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const head = await git(f.wt, 'rev-parse', 'HEAD');
    const plan = await planOf(t);
    expect(plan.needsUnpushedOverride).toBe(false);

    const res = await archive(t, plan);
    expect(res.statusCode).toBe(200);
    const rec = res.json();
    expect(rec.archiveDir).toBe(path.join(t.archiveRoot, 'K-1'));
    expect(rec.links[0]).toMatchObject({ repoName: 'app', branch: 'feat', headSha: head, worktreeRemoved: true, branchDeleted: false, hadUnpushed: false });

    // worktree gone, branch kept, remote untouched
    expect(fs.existsSync(f.wt)).toBe(false);
    expect(await git(f.repo, 'branch', '--list', 'feat')).toContain('feat');
    expect(await remoteBranches(f)).toContain('feat');
    expect(await git(f.repo, 'worktree', 'list', '--porcelain')).not.toContain(f.wt);

    // the archive: patch + info + readme + summary
    const files = archivedFiles(rec.archiveDir);
    expect(files).toEqual(expect.arrayContaining(['summary.json', '1-app-feat/changes.patch', '1-app-feat/info.json', '1-app-feat/README.txt']));
    const info = JSON.parse(fs.readFileSync(path.join(rec.archiveDir, '1-app-feat', 'info.json'), 'utf8'));
    expect(info).toMatchObject({ branch: 'feat', headSha: head, workItemKey: 'K-1', dirtyCount: 4 });
    expect(info.ignoredEntries.sort()).toEqual(['.env', 'node_modules/']);

    // RESTORE: a fresh worktree at the saved commit plus the patch reproduces the exact uncommitted state.
    const restored = path.join(f.base, 'restored');
    await git(f.repo, 'worktree', 'add', '-q', '--detach', restored, head);
    await git(restored, 'apply', '--binary', path.join(rec.archiveDir, '1-app-feat', 'changes.patch'));
    expect(fs.readFileSync(path.join(restored, 'f.txt'), 'utf8')).toBe('edited\n');
    expect(fs.readFileSync(path.join(restored, 'staged.txt'), 'utf8')).toBe('staged\n');
    expect(fs.readFileSync(path.join(restored, 'untracked file.txt'), 'utf8')).toBe('untracked\n');
    expect([...fs.readFileSync(path.join(restored, 'blob.bin'))]).toEqual([0, 1, 2, 3, 0, 255, 254]);
    expect(fs.existsSync(path.join(restored, '.env'))).toBe(false); // ignored files are documented as not saved

    // status and read-only record
    const item = (await t.call('GET', `/api/work-items/${t.wi.id}`)).json();
    expect(item.status).toBe('Archived');
    const again = (await t.call('GET', `/api/work-items/${t.wi.id}/archive`)).json();
    expect(again).toMatchObject({ archiveDir: rec.archiveDir, links: [{ branch: 'feat', worktreeRemoved: true }] });
    // the link survives as a dangling record
    expect((await t.call('GET', `/api/work-items/${t.wi.id}/links`)).json()[0]).toMatchObject({ state: 'dangling' });
    await t.app.close();
  });

  it('keeps unpushed commits in a verified bundle when overridden', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'work.txt'), 'valuable\n');
    await git(f.wt, 'add', '.');
    await git(f.wt, 'commit', '-q', '-m', 'valuable local commit');
    const sha = await git(f.wt, 'rev-parse', 'HEAD');
    const t = await bootDone(f);
    const plan = await planOf(t);
    const res = await archive(t, plan, { allowUnpushed: true, deleteBranches: true });
    expect(res.statusCode).toBe(200);
    const rec = res.json();
    expect(rec.links[0]).toMatchObject({ hadUnpushed: true, worktreeRemoved: true, branchDeleted: true });
    // the local branch is gone, but the bundle brings the commit back
    expect(await git(f.repo, 'branch', '--list', 'feat')).toBe('');
    const bundle = path.join(rec.archiveDir, '1-app-feat', 'unpushed.bundle');
    expect(fs.statSync(bundle).size).toBeGreaterThan(0);
    await git(f.repo, 'fetch', '-q', bundle, 'feat:restored-feat');
    expect(await git(f.repo, 'rev-parse', 'restored-feat')).toBe(sha);
    await t.app.close();
  });

  it('deletes only the local branch on request and never touches remote branches', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootDone(f);
    const seen: string[][] = [];
    const real = t.app.ctx.runner;
    t.app.ctx.runner = { ...real, run: (c, a, o) => (seen.push([c, ...a]), real.run(c, a, o)) } as Runner;
    const plan = await planOf(t);
    const res = await archive(t, plan, { deleteBranches: true });
    expect(res.json().links[0]).toMatchObject({ branchDeleted: true });
    expect(await git(f.repo, 'branch', '--list', 'feat')).toBe('');
    expect(await remoteBranches(f)).toContain('feat'); // remote branch survives
    expect(seen.some((c) => c[1] === 'push' || c.includes('--delete') || c.includes('-r'))).toBe(false);
    await t.app.close();
  });

  it('refuses to delete a protected branch even when asked', async () => {
    const f = await fixture();
    const wt2 = path.join(f.base, 'wt-develop');
    await git(f.repo, 'worktree', 'add', '-q', '--no-track', wt2, '-b', 'develop', 'origin/main');
    await git(wt2, 'push', '-q', '-u', 'origin', 'develop');
    const t = await bootDone(f);
    await t.call('POST', `/api/work-items/${t.wi.id}/links`, { repoPath: f.repo, worktreePath: wt2 });
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const plan = await planOf(t);
    const res = await archive(t, plan, { deleteBranches: true });
    expect(res.statusCode).toBe(200);
    expect(await git(f.repo, 'branch', '--list', 'develop')).toContain('develop');
    expect(res.json().results.some((r: { detail: string }) => /protected branch/.test(r.detail))).toBe(true);
    await t.app.close();
  });

  it('handles Work Items with no links and with dangling links', async () => {
    const f = await fixture();
    const t = await bootDone(f);
    rm(f.wt); // vanished outside the app
    const plan = await planOf(t);
    expect(plan.links[0]).toMatchObject({ kind: 'nothing_to_do' });
    expect((await archive(t, plan)).statusCode).toBe(200);

    const bare = (await t.call('POST', '/api/work-items', { key: 'K-2', title: 'plain', status: 'Done' })).json();
    const p2 = (await t.call('GET', `/api/work-items/${bare.id}/archive-plan`)).json();
    expect(p2.links).toEqual([]);
    const done = await t.call('POST', `/api/work-items/${bare.id}/archive`, { confirm: true, planHash: p2.planHash });
    expect(done.statusCode).toBe(200);
    expect((await t.call('GET', `/api/work-items/${bare.id}`)).json().status).toBe('Archived');
    await t.app.close();
  });
});

describe('archive: written and verified before any deletion', () => {
  it('removes nothing when the archive cannot be written', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    fs.writeFileSync(path.join(f.base, 'not-a-dir'), 'x');
    const t = await bootDone(f, { archiveRoot: path.join(f.base, 'not-a-dir', 'archive') }); // cannot mkdir under a file
    fs.writeFileSync(path.join(f.wt, 'precious.txt'), 'keep');
    const plan = await planOf(t);
    const res = await archive(t, plan);
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toBe('archive_failed');
    expect(res.json().message).toMatch(/nothing was removed/);
    expect(fs.readFileSync(path.join(f.wt, 'precious.txt'), 'utf8')).toBe('keep');
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Done');
    await t.app.close();
  });

  it('removes nothing, and cleans up its own folder, when verification fails', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    fs.writeFileSync(path.join(f.wt, 'precious.txt'), 'keep');
    const t = await bootDone(f);
    const real = t.app.ctx.runner;
    // the patch never checks out against the live worktree
    t.app.ctx.runner = { ...real, run: (c, a, o) => (a.includes('apply') && a.includes('--check') ? Promise.resolve({ stdout: '', stderr: 'error: patch failed', exitCode: 1 }) : real.run(c, a, o)) } as Runner;
    const plan = await planOf(t);
    const res = await archive(t, plan);
    expect(res.statusCode).toBe(500);
    expect(res.json().message).toMatch(/does not match the worktree/);
    expect(fs.readFileSync(path.join(f.wt, 'precious.txt'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(t.archiveRoot, 'K-1'))).toBe(false);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Done');
    await t.app.close();
  });

  it('keeps the verified archive and does not mark the item archived if removal fails part-way', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootDone(f);
    const real = t.app.ctx.runner;
    t.app.ctx.runner = { ...real, run: (c, a, o) => (a.includes('worktree') && a.includes('remove') ? Promise.resolve({ stdout: '', stderr: 'fatal: boom', exitCode: 128 }) : real.run(c, a, o)) } as Runner;
    const plan = await planOf(t);
    const res = await archive(t, plan);
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toBe('partial_archive');
    expect(res.json().message).toContain('boom');
    expect(fs.existsSync(path.join(t.archiveRoot, 'K-1', '1-app-feat', 'info.json'))).toBe(true);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Done');
    await t.app.close();
  });
});

describe('archived items are read-only', () => {
  it('refuses edits, to-dos, links and archive-by-status; still allows reading', async () => {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootDone(f);
    const todo = (await t.call('POST', `/api/work-items/${t.wi.id}/todos`, { text: 'a' })).json();
    const plan = await planOf(t);
    expect((await archive(t, plan)).statusCode).toBe(200);
    const id = t.wi.id;
    const link = (await t.call('GET', `/api/work-items/${id}/links`)).json()[0];

    for (const [method, url, payload] of [
      ['PATCH', `/api/work-items/${id}`, { title: 'new' }],
      ['PATCH', `/api/work-items/${id}`, { notesMd: 'x' }],
      ['DELETE', `/api/work-items/${id}`, undefined],
      ['POST', `/api/work-items/${id}/todos`, { text: 'b' }],
      ['PATCH', `/api/todos/${todo.id}`, { done: true }],
      ['DELETE', `/api/todos/${todo.id}`, undefined],
      ['POST', `/api/work-items/${id}/worktrees`, { repoPath: f.repo }],
      ['POST', `/api/work-items/${id}/links`, { repoPath: f.repo, worktreePath: f.wt }],
      ['DELETE', `/api/links/${link.id}`, undefined],
      ['POST', `/api/links/${link.id}/commit`, { message: 'x' }],
    ] as const) {
      const res = await t.call(method, url, payload as Record<string, unknown> | undefined);
      expect(res.statusCode, `${method} ${url}`).toBe(409);
      expect(res.json().error).toBe('archived');
    }
    expect((await t.call('GET', `/api/work-items/${id}`)).statusCode).toBe(200);
    expect((await t.call('GET', `/api/work-items/${id}/todos`)).json()).toHaveLength(1);
    expect((await t.call('POST', `/api/work-items/${id}/archive`, { confirm: true, planHash: 'x' })).json().error).toBe('already_archived');
    await t.app.close();
  });

  it('does not let Archived be chosen as a plain status', async () => {
    const f = await fixture();
    const t = await bootDone(f);
    expect((await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Archived' })).statusCode).toBe(400);
    expect((await t.call('POST', '/api/work-items', { key: 'K-9', title: 'x', status: 'Archived' })).statusCode).toBe(400);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Done');
    await t.app.close();
  });
});
