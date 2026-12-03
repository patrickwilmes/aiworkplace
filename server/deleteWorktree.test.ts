import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bootLinked, cleanupFixtures, fixture, git } from './gitfixture.ts';

afterAll(cleanupFixtures);

type Booted = Awaited<ReturnType<typeof bootLinked>>;
const plan = async (t: Booted) => (await t.call('GET', `${t.base}/delete-worktree-plan`)).json();
const del = (t: Booted, p: { planHash: string }, allowDirty?: boolean) => t.call('POST', `${t.base}/delete-worktree`, { planHash: p.planHash, allowDirty });

describe('Delete Worktree', () => {
  it.each(['Inbox', 'In progress', 'In review', 'Done'])('deletes a clean worktree at %s and keeps everything else', async (status) => {
    const f = await fixture();
    const t = await bootLinked(f);
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status });
    const remoteBefore = await git(f.origin, 'branch', '--list');
    const res = await del(t, await plan(t));
    expect(res.statusCode).toBe(204);
    expect(fs.existsSync(f.wt)).toBe(false);
    expect(await git(f.repo, 'branch', '--list', 'feat')).toContain('feat');
    expect(await git(f.origin, 'branch', '--list')).toBe(remoteBefore);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe(status);
    const [l] = (await t.call('GET', `/api/work-items/${t.wi.id}/links`)).json();
    expect(l).toMatchObject({ id: t.link.id, branch: 'feat', worktreePath: null, state: 'ok', reason: null });
    await t.app.close();
  });

  it('refuses a stale plan hash and changes nothing', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const p = await plan(t);
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'x');
    const res = await del(t, p);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('plan_changed');
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();
  });

  it('refuses uncommitted changes without the override and deletes with it', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'x');
    fs.writeFileSync(path.join(f.wt, 'README.md'), 'changed');
    const p = await plan(t);
    expect(p.needsDirtyOverride).toBe(true);
    expect(p.dirtyCount).toBeGreaterThan(0);
    expect(p.blockers).toEqual([]);
    const res = await del(t, p);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('uncommitted_changes');
    expect(fs.existsSync(f.wt)).toBe(true);
    expect((await del(t, p, true)).statusCode).toBe(204);
    expect(fs.existsSync(f.wt)).toBe(false);
    await t.app.close();
  });

  it('lists ignored files and keeps unpushed commits on the local branch', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    fs.writeFileSync(path.join(f.wt, '.gitignore'), 'node_modules/\n');
    await git(f.wt, 'add', '.gitignore');
    await git(f.wt, 'commit', '-m', 'ignore');
    fs.mkdirSync(path.join(f.wt, 'node_modules'));
    fs.writeFileSync(path.join(f.wt, 'node_modules', 'x.js'), 'x');
    const p = await plan(t);
    expect(p.unpushedCount).toBe(1);
    expect(p.ignoredEntries.join(' ')).toContain('node_modules');
    expect(p.needsDirtyOverride).toBe(false);
    expect((await del(t, p)).statusCode).toBe(204);
    expect(fs.existsSync(f.wt)).toBe(false);
    expect(await git(f.repo, 'log', '--format=%s', '-1', 'feat')).toContain('ignore');
    await t.app.close();
  });

  it('refuses a locked worktree', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    await git(f.repo, 'worktree', 'lock', f.wt);
    const res = await del(t, await plan(t));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/locked/);
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();
  });

  it('refuses the main checkout', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const wi = (await t.call('POST', '/api/work-items', { key: 'K-2', title: 'other' })).json();
    const row = t.app.ctx.db.sqlite.prepare('insert into links (work_item_id, repo_path, branch, worktree_path, created_at) values (?, ?, ?, ?, ?) returning id')
      .get(wi.id, f.repo, 'main', f.repo, Date.now()) as { id: number };
    const p = (await t.call('GET', `/api/links/${row.id}/delete-worktree-plan`)).json();
    expect(p.blockers.join(' ')).toMatch(/main checkout/);
    const res = await t.call('POST', `/api/links/${row.id}/delete-worktree`, { planHash: p.planHash });
    expect(res.statusCode).toBe(409);
    expect(fs.existsSync(f.repo)).toBe(true);
    await t.app.close();
  });

  it('refuses a path that git does not register', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const p = await plan(t);
    t.app.ctx.db.sqlite.prepare('update links set worktree_path = ? where id = ?').run(path.join(f.projects, 'stray'), t.link.id);
    fs.mkdirSync(path.join(f.projects, 'stray'));
    const res = await del(t, p);
    expect(res.statusCode).toBe(409);
    expect(fs.existsSync(path.join(f.projects, 'stray'))).toBe(true);
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();
  });

  it('refuses an Archived Work Item and a worktree-less Link', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const p = await plan(t);
    t.app.ctx.db.sqlite.prepare("update work_items set status = 'Archived' where id = ?").run(t.wi.id);
    expect((await del(t, p)).statusCode).toBe(409);
    expect((await t.call('GET', `${t.base}/delete-worktree-plan`)).statusCode).toBe(409);
    expect(fs.existsSync(f.wt)).toBe(true);
    await t.app.close();

    const g = await fixture();
    const u = await bootLinked(g);
    await del(u, await plan(u));
    const again = await u.call('GET', `${u.base}/delete-worktree-plan`);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('no_worktree');
    await u.app.close();
  });

  it('stops Needs Attention flagging a deleted dirty or unpushed Worktree', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local');
    const kinds = async () => (t.app.ctx.statusCache.invalidate(), (await t.call('GET', '/api/attention')).json().items.map((i: { kind: string }) => i.kind));
    expect(await kinds()).toEqual(expect.arrayContaining(['unpushed_commits', 'dirty_worktree']));
    expect((await del(t, await plan(t), true)).statusCode).toBe(204);
    expect(await kinds()).toEqual([]);
    await t.app.close();
  });

  it('deleting one of two Worktrees leaves the other untouched', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const wt2 = path.join(f.base, 'wt2');
    await git(f.repo, 'worktree', 'add', '-q', '--no-track', wt2, '-b', 'feat2', 'origin/main');
    const added = (await t.call('POST', `/api/work-items/${t.wi.id}/links`, { repoPath: f.repo, worktreePath: wt2 })).json();
    const other = added.find((l: { worktreePath: string }) => l.worktreePath === wt2);
    expect((await del(t, await plan(t))).statusCode).toBe(204);
    expect(fs.existsSync(wt2)).toBe(true);
    const links = (await t.call('GET', `/api/work-items/${t.wi.id}/links?refresh=1`)).json();
    expect(links.find((l: { id: number }) => l.id === other.id)).toMatchObject({ worktreePath: wt2, state: 'ok' });
    expect(links.find((l: { id: number }) => l.id === t.link.id)).toMatchObject({ worktreePath: null, state: 'ok' });
    await t.app.close();
  });

  it('lets Archive run afterwards with nothing to do for the worktree-less Link', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'Done' });
    expect((await del(t, await plan(t))).statusCode).toBe(204);
    const ap = (await t.call('GET', `/api/work-items/${t.wi.id}/archive-plan`)).json();
    expect(ap.links[0].kind).toBe('nothing_to_do');
    const res = await t.call('POST', `/api/work-items/${t.wi.id}/archive`, { confirm: true, planHash: ap.planHash });
    expect(res.statusCode).toBe(200);
    expect((await t.call('GET', `/api/work-items/${t.wi.id}`)).json().status).toBe('Archived');
    await t.app.close();
  });
});
