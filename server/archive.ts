import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { ArchiveBody, ArchivePlan, ArchivePlanLink, ArchiveRecord, Link, WorkItem } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { parsePorcelainZ } from './changes.ts';
import { archiveRecords, workItems } from './db/schema.ts';
import { parseWorktreeList } from './gitParse.ts';
import { managedMap } from './repos.ts';
import { isProtectedBranch } from './push.ts';
import { removeArchivedFromQueue } from './queues.ts';
import { touchWorkItem } from './workItems.ts';
import { listLinks, normalizePath, slugify, WorktreeError } from './worktrees.ts';

const T = 60_000;
const BIG = 256 * 1024 * 1024;
const MAX_UNTRACKED = 2000;
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

export const git = (ctx: AppContext, cwd: string, args: string[], extra: { stdin?: string; timeoutMs?: number } = {}) =>
  ctx.runner.run('git', ['-c', 'core.quotepath=false', ...args], { cwd, timeoutMs: extra.timeoutMs ?? T, maxBuffer: BIG, stdin: extra.stdin });

/** `<root>/<key>`, or with a timestamp if that already exists. The key is validated: no separators. */
function plannedDir(ctx: AppContext, key: string): string {
  const base = path.join(ctx.archiveRoot, key);
  if (!fs.existsSync(base)) return base;
  return `${base}-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`;
}

export interface LinkFacts {
  link: Link;
  plan: ArchivePlanLink;
  /** Hash of the worktree's visible state: ties the plan to what the user saw. */
  signature: string;
  untracked: string[];
}

export async function factsFor(ctx: AppContext, link: Link): Promise<LinkFacts> {
  const base = {
    linkId: link.id, repoName: link.repoName, repoPath: link.repoPath, branch: link.branch, worktreePath: link.worktreePath,
    headSha: null as string | null, dirtyCount: 0, dirtyFiles: [] as ArchivePlanLink['dirtyFiles'],
    unpushedCount: 0, unpushedCommits: [] as string[], ignoredEntries: [] as string[],
  };
  if (link.state !== 'ok' || !link.worktreePath) {
    const why = link.reason ? link.reason.replace(/_/g, ' ') : 'no worktree is recorded';
    return {
      link, signature: `none:${link.id}:${link.reason}`, untracked: [],
      plan: { ...base, kind: 'nothing_to_do', steps: [`Nothing to do for this branch: the worktree is not available (${why}).`], problems: [] },
    };
  }
  const wtPath = link.worktreePath;
  const problems: string[] = [];

  const list = await git(ctx, link.repoPath, ['worktree', 'list', '--porcelain']);
  const wt = list.exitCode === 0 ? parseWorktreeList(list.stdout).find((w) => normalizePath(w.path) === normalizePath(wtPath)) : undefined;
  if (!wt) problems.push('git does not list this worktree for the repository.');
  else {
    if (wt.isMain || normalizePath(wtPath) === normalizePath(link.repoPath)) {
      problems.push('This path is the Repository\'s main checkout, not a linked worktree. It will never be removed.');
    }
    if (wt.locked) problems.push('The worktree is locked. Unlock it (git worktree unlock) if you really want it archived.');
  }

  const head = await git(ctx, wtPath, ['rev-parse', 'HEAD']);
  const st = await git(ctx, wtPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const files = st.exitCode === 0 ? parsePorcelainZ(st.stdout) : [];
  const untracked = files.filter((f) => f.untracked).map((f) => f.path);
  if (untracked.length > MAX_UNTRACKED) problems.push(`${untracked.length} untracked files is too many to save safely (limit ${MAX_UNTRACKED}). Commit or clean some first.`);

  const count = await git(ctx, wtPath, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  const unpushedCount = count.exitCode === 0 ? Number(count.stdout.trim()) : 0;
  const subjects = unpushedCount
    ? (await git(ctx, wtPath, ['log', '-n', '10', '--format=%h %s', 'HEAD', '--not', '--remotes'])).stdout.split('\n').filter(Boolean)
    : [];
  const ign = await git(ctx, wtPath, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  const ignored = ign.exitCode === 0 ? ign.stdout.split('\0').filter(Boolean) : [];

  const headSha = head.exitCode === 0 ? head.stdout.trim() : null;
  const steps = [
    files.length ? `Save ${files.length} uncommitted change${files.length === 1 ? '' : 's'} (tracked and untracked) to changes.patch` : 'No uncommitted changes to save',
    `Save branch and commit info (${link.branch} at ${headSha?.slice(0, 8) ?? 'unknown'}) to info.json`,
    ...(unpushedCount ? [`Save the ${unpushedCount} unpushed commit${unpushedCount === 1 ? '' : 's'} to unpushed.bundle`] : []),
    'Verify the saved files (checksums, and the patch is checked against the live worktree) before anything is removed',
    `Remove the worktree ${wtPath} (git worktree remove --force)`,
    `Keep the local branch "${link.branch}" unless you choose to delete it; the remote branch is never touched`,
  ];
  return {
    link, untracked,
    signature: sha256(JSON.stringify([link.id, wtPath, link.branch, headSha, st.stdout, unpushedCount, ignored])),
    plan: {
      ...base, kind: 'worktree', headSha, dirtyCount: files.length,
      dirtyFiles: files.slice(0, 50).map((f) => ({ path: f.path, code: f.code })),
      unpushedCount, unpushedCommits: subjects, ignoredEntries: ignored.slice(0, 20), steps, problems,
    },
  };
}

async function gather(ctx: AppContext, item: WorkItem) {
  const all = await listLinks(ctx.db, ctx.runner, item.id, { cache: ctx.statusCache, bases: ctx.baseRefs, force: true });
  return Promise.all(all.map((l) => factsFor(ctx, l)));
}

function toPlan(ctx: AppContext, item: WorkItem, facts: LinkFacts[]): ArchivePlan {
  const links_ = facts.map((f) => f.plan);
  const needs = links_.some((l) => l.unpushedCount > 0);
  const blockers = [
    ...links_.flatMap((l) => l.problems.map((p) => `${l.repoName} / ${l.branch}: ${p}`)),
    ...(needs ? [`Unpushed commits exist (${links_.filter((l) => l.unpushedCount).map((l) => `${l.repoName}: ${l.unpushedCount}`).join(', ')}). Push them, or explicitly allow archiving anyway.`] : []),
  ];
  const ignored = links_.some((l) => l.ignoredEntries.length);
  return {
    workItemKey: item.key,
    archiveDir: plannedDir(ctx, item.key),
    links: links_,
    needsUnpushedOverride: needs,
    blockers,
    notes: [
      'Remote branches are never deleted.',
      ...(ignored ? ['Files that git ignores (for example node_modules or .env) are NOT saved and are deleted together with the worktree.'] : []),
      'Nothing is removed until the saved files have been written and verified.',
    ],
    planHash: sha256(JSON.stringify([item.key, item.status, facts.map((f) => f.signature)])),
  };
}

export async function buildPlan(ctx: AppContext, item: WorkItem): Promise<ArchivePlan> {
  return toPlan(ctx, item, await gather(ctx, item));
}

/** Last check before `git worktree remove`: still registered, unlocked and not the main checkout. */
export async function isRemovable(ctx: AppContext, repoPath: string, wt: string): Promise<boolean> {
  const list = await git(ctx, repoPath, ['worktree', 'list', '--porcelain']);
  const w = list.exitCode === 0 ? parseWorktreeList(list.stdout).find((x) => normalizePath(x.path) === normalizePath(wt)) : undefined;
  return !!w && !w.isMain && !w.locked && normalizePath(wt) !== normalizePath(repoPath);
}

interface Saved { linkId: number; dir: string; patchBytes: number; hadUnpushed: boolean }

async function savePatch(ctx: AppContext, wt: string, untracked: string[]): Promise<Buffer> {
  const tracked = await git(ctx, wt, ['diff', 'HEAD', '--binary', '--no-color', '--no-ext-diff']);
  if (tracked.exitCode !== 0) throw new Error(`git diff failed: ${tracked.stderr.trim()}`);
  const parts: Buffer[] = [Buffer.from(tracked.stdout)];
  for (const f of untracked) {
    // --no-index exits 1 when the files differ, which is the expected case.
    const r = await git(ctx, wt, ['diff', '--no-index', '--binary', '--no-color', '--', '/dev/null', f]);
    if (r.exitCode > 1) throw new Error(`git diff failed for ${f}: ${r.stderr.trim()}`);
    parts.push(Buffer.from(r.stdout));
  }
  return Buffer.concat(parts);
}

/** Phase 1: write everything and prove it is readable and correct. Throws before anything is deleted. */
async function saveAndVerify(ctx: AppContext, item: WorkItem, facts: LinkFacts[], dir: string): Promise<Saved[]> {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir); // not recursive on the leaf: fail rather than reuse an existing folder
  const saved: Saved[] = [];
  let n = 0;
  for (const f of facts.filter((x) => x.plan.kind === 'worktree')) {
    const p = f.plan;
    const wt = p.worktreePath!;
    const sub = path.join(dir, `${++n}-${slugify(p.repoName) || 'repo'}-${slugify(p.branch) || 'branch'}`);
    fs.mkdirSync(sub);

    const patch = await savePatch(ctx, wt, f.untracked);
    const patchFile = path.join(sub, 'changes.patch');
    if (patch.length) fs.writeFileSync(patchFile, patch);

    const bundleFile = path.join(sub, 'unpushed.bundle');
    if (p.unpushedCount > 0) {
      const ref = p.branch ? `refs/heads/${p.branch}` : 'HEAD';
      const b = await git(ctx, p.repoPath, ['bundle', 'create', bundleFile, ref, '--not', '--remotes']);
      if (b.exitCode !== 0) throw new Error(`git bundle failed: ${b.stderr.trim()}`);
    }

    const info = {
      workItemKey: item.key, repoPath: p.repoPath, repoName: p.repoName, worktreePath: wt, branch: p.branch,
      headSha: p.headSha, dirtyFiles: p.dirtyFiles, dirtyCount: p.dirtyCount, unpushedCommits: p.unpushedCommits,
      unpushedCount: p.unpushedCount, ignoredEntries: p.ignoredEntries, mr: f.link.mr, archivedAt: new Date().toISOString(),
      patchSha256: patch.length ? sha256(patch) : null,
    };
    fs.writeFileSync(path.join(sub, 'info.json'), JSON.stringify(info, null, 2) + '\n');
    fs.writeFileSync(path.join(sub, 'README.txt'), [
      `Archive of ${item.key}: ${p.repoName} / ${p.branch}`,
      '',
      'To get the work back:',
      `  git -C "${p.repoPath}" worktree add --detach <new-folder> ${p.headSha ?? '<sha from info.json>'}`,
      patch.length ? '  cd <new-folder> && git apply --binary <this-folder>/changes.patch' : '  (there were no uncommitted changes)',
      p.unpushedCount ? `  git -C "${p.repoPath}" fetch <this-folder>/unpushed.bundle ${p.branch}:${p.branch}` : '',
      '',
    ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n'));

    // ---- verify, from disk, before trusting any of it ----
    if (patch.length) {
      const back = fs.readFileSync(patchFile);
      if (back.length !== patch.length || sha256(back) !== sha256(patch)) throw new Error('changes.patch did not read back identically');
      // The patch must be exactly the worktree's uncommitted state: reversing it applies cleanly.
      const chk = await git(ctx, wt, ['apply', '--check', '--reverse', '--binary', '--whitespace=nowarn', patchFile]);
      if (chk.exitCode !== 0) throw new Error(`changes.patch does not match the worktree: ${chk.stderr.trim()}`);
    } else if (p.dirtyCount > 0) {
      throw new Error('the worktree has uncommitted changes but the patch came out empty');
    }
    if (p.unpushedCount > 0) {
      if (!fs.existsSync(bundleFile) || fs.statSync(bundleFile).size === 0) throw new Error('unpushed.bundle was not written');
      const v = await git(ctx, p.repoPath, ['bundle', 'verify', bundleFile]);
      if (v.exitCode !== 0) throw new Error(`unpushed.bundle failed verification: ${v.stderr.trim()}`);
    }
    const infoBack = JSON.parse(fs.readFileSync(path.join(sub, 'info.json'), 'utf8')) as { patchSha256: string | null };
    if (infoBack.patchSha256 !== info.patchSha256) throw new Error('info.json did not read back identically');
    saved.push({ linkId: p.linkId, dir: sub, patchBytes: patch.length, hadUnpushed: p.unpushedCount > 0 });
  }
  return saved;
}

export async function archiveWorkItem(ctx: AppContext, item: WorkItem, body: ArchiveBody): Promise<ArchiveRecord> {
  if (item.status === 'Archived') throw new WorktreeError('already_archived', 'This Work Item is already archived.', 409);
  const facts = await gather(ctx, item);
  const plan = toPlan(ctx, item, facts);
  if (plan.planHash !== body.planHash) {
    throw new WorktreeError('plan_changed', 'The worktrees changed since you opened the confirmation screen. Review the updated plan and confirm again. Nothing was changed.', 409);
  }
  const hard = plan.links.flatMap((l) => l.problems.map((p) => `${l.repoName} / ${l.branch}: ${p}`));
  if (hard.length) throw new WorktreeError('cannot_archive', hard.join('\n'), 409);
  if (plan.needsUnpushedOverride && !body.allowUnpushed) {
    throw new WorktreeError('unpushed_commits', `Some branches have unpushed commits. Push them, or confirm that you want to archive anyway. Nothing was changed.\n\n${plan.blockers.join('\n')}`, 409);
  }

  const dir = plan.archiveDir;
  const results: ArchiveRecord['results'] = [];
  let saved: Saved[];
  try {
    saved = await saveAndVerify(ctx, item, facts, dir);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // only the folder this run created
    throw new WorktreeError('archive_failed', `Could not save and verify the archive, so nothing was removed: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  results.push({ linkId: null, step: 'save and verify', ok: true, detail: `Archive written to ${dir}` });

  // ---- Phase 2: destructive, only now that the archive is verified ----
  const outLinks: ArchiveRecord['links'] = [];
  for (const f of facts.filter((x) => x.plan.kind === 'worktree')) {
    const p = f.plan;
    const wt = p.worktreePath!;
    const entry: ArchiveRecord['links'][number] = {
      repoName: p.repoName, branch: p.branch, headSha: p.headSha, dir: saved.find((s) => s.linkId === p.linkId)?.dir ?? null,
      patchBytes: saved.find((s) => s.linkId === p.linkId)?.patchBytes ?? 0, hadUnpushed: p.unpushedCount > 0,
      worktreeRemoved: false, branchDeleted: false,
    };
    outLinks.push(entry);

    // Re-check immediately before deleting: still a registered, unlocked, linked (non-main) worktree.
    if (!(await isRemovable(ctx, p.repoPath, wt))) {
      results.push({ linkId: p.linkId, step: 'remove worktree', ok: false, detail: 'Refused: the path is no longer a removable linked worktree.' });
      throw partial(results, dir);
    }
    const rm = await git(ctx, p.repoPath, ['worktree', 'remove', '--force', wt]);
    if (rm.exitCode !== 0 || fs.existsSync(wt)) {
      results.push({ linkId: p.linkId, step: 'remove worktree', ok: false, detail: rm.stderr.trim() || 'the folder still exists' });
      throw partial(results, dir);
    }
    entry.worktreeRemoved = true;
    results.push({ linkId: p.linkId, step: 'remove worktree', ok: true, detail: wt });

    if (body.deleteBranches) {
      const others = (ctx.db.sqlite.prepare('select count(*) n from links where repo_path = ? and branch = ? and id != ?')
        .get(p.repoPath, p.branch, p.linkId) as { n: number }).n;
      const baseRef = await ctx.baseRefs.resolve(p.repoPath, managedMap(ctx.db).get(p.repoPath)?.baseBranch ?? null);
      const base = baseRef?.replace(/^origin\//, '');
      if (isProtectedBranch(p.branch, [base])) {
        results.push({ linkId: p.linkId, step: 'delete local branch', ok: true, detail: `Kept "${p.branch}": it is a default or protected branch.` });
      } else if (others > 0) {
        results.push({ linkId: p.linkId, step: 'delete local branch', ok: true, detail: `Kept "${p.branch}": another Work Item links to it.` });
      } else {
        const del = await git(ctx, p.repoPath, ['branch', '-D', '--', p.branch]);
        entry.branchDeleted = del.exitCode === 0;
        results.push({ linkId: p.linkId, step: 'delete local branch', ok: del.exitCode === 0, detail: del.exitCode === 0 ? p.branch : del.stderr.trim() });
      }
    }
  }

  const now = Date.now();
  const record: ArchiveRecord = { workItemId: item.id, archivedAt: now, archiveDir: dir, results, links: outLinks };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...record, workItemKey: item.key, title: item.title }, null, 2) + '\n');
  ctx.db.sqlite.transaction(() => {
    removeArchivedFromQueue(ctx.db, item.id);
    ctx.db.db.update(workItems).set({ status: 'Archived' }).where(eq(workItems.id, item.id)).run();
    touchWorkItem(ctx.db, item.id, now);
    ctx.db.db.insert(archiveRecords).values({ workItemId: item.id, archivedAt: now, archiveDir: dir, summaryJson: JSON.stringify({ results, links: outLinks }) }).run();
  })();
  ctx.scanner.invalidate();
  ctx.statusCache.invalidate();
  return record;
}

function partial(results: ArchiveRecord['results'], dir: string) {
  return new WorktreeError('partial_archive',
    `Archiving stopped part-way. The archive in ${dir} is complete and verified, but the Work Item was NOT marked archived.\n${results.map((r) => `${r.ok ? '✓' : '✗'} ${r.step}: ${r.detail}`).join('\n')}\nFix the problem and archive again.`, 500);
}

export function getArchiveRecord(ctx: AppContext, workItemId: number): ArchiveRecord | null {
  const row = ctx.db.db.select().from(archiveRecords).where(eq(archiveRecords.workItemId, workItemId)).get();
  if (!row) return null;
  const s = JSON.parse(row.summaryJson) as Pick<ArchiveRecord, 'results' | 'links'>;
  return { workItemId, archivedAt: row.archivedAt, archiveDir: row.archiveDir, results: s.results, links: s.links };
}
