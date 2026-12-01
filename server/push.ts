import { eq } from 'drizzle-orm';
import type { Forge, MergeRequestDraft, WorkItem } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { links } from './db/schema.ts';
import { ForgeCliError } from './forge.ts';
import { inferForge, remoteHost } from './gitParse.ts';
import { managedMap } from './repos.ts';
import type { ResolvedLink } from './routes/changes.ts';
import { WorktreeError } from './worktrees.ts';

const GIT_NO_PROMPT = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

const ALWAYS_PROTECTED = new Set(['main', 'master', 'develop', 'development', 'dev', 'trunk', 'production', 'prod', 'stable', 'release']);

/** Default and conventionally protected branches. `extra` adds the repo's own base/default branch. */
export function isProtectedBranch(branch: string, extra: readonly (string | null | undefined)[] = []): boolean {
  const b = branch.toLowerCase();
  if (ALWAYS_PROTECTED.has(b) || /^release[/-]/.test(b)) return true;
  return extra.some((e) => !!e && e.toLowerCase() === b);
}

async function git(ctx: AppContext, cwd: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs = 30_000) {
  return ctx.runner.run('git', args, { cwd, timeoutMs, env });
}

async function liveBranch(ctx: AppContext, cwd: string): Promise<string | null> {
  const r = await git(ctx, cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return r.exitCode === 0 ? r.stdout.trim() || null : null;
}

async function baseBranchOf(ctx: AppContext, l: ResolvedLink): Promise<string | null> {
  return l.baseRef ? l.baseRef.replace(/^origin\//, '') : null;
}

export async function protectionReason(ctx: AppContext, l: ResolvedLink, branch: string): Promise<string | null> {
  const base = await baseBranchOf(ctx, l);
  return isProtectedBranch(branch, [base])
    ? `"${branch}" is a default or protected branch. This app never pushes to those; work on a feature branch.`
    : null;
}

function linkRow(ctx: AppContext, id: number) {
  const row = ctx.db.db.select().from(links).where(eq(links.id, id)).get();
  if (!row) throw new WorktreeError('not_found', 'Link not found', 404);
  return row;
}

/**
 * `git push -u origin refs/heads/<b>:refs/heads/<b>`. The argv is fixed: no force flag, no `+`
 * refspec, and an explicit destination so config such as `remote.origin.push` cannot redirect it.
 */
export async function pushBranch(ctx: AppContext, l: ResolvedLink): Promise<void> {
  const row = linkRow(ctx, l.id);
  const branch = await liveBranch(ctx, l.worktreePath);
  if (!branch) throw new WorktreeError('detached_head', 'The worktree has a detached HEAD. Check out a branch first.', 409);
  if (branch !== row.branch) {
    throw new WorktreeError('branch_mismatch', `This worktree is on "${branch}", but the Work Item is linked to "${row.branch}". Switch back (or re-link) before pushing.`, 409);
  }
  const blocked = await protectionReason(ctx, l, branch);
  if (blocked) throw new WorktreeError('protected_branch', blocked, 403);

  const spec = `refs/heads/${branch}:refs/heads/${branch}`;
  const r = await git(ctx, l.worktreePath, ['push', '-u', 'origin', spec], GIT_NO_PROMPT, 120_000);
  if (r.exitCode === 0) return;
  const err = (r.stderr || r.stdout).trim();
  if (/rejected|non-fast-forward|fetch first|stale info/i.test(err)) {
    throw new WorktreeError('push_rejected',
      `The remote has commits this branch lacks, or its history differs. This app never force-pushes: update the branch in a terminal (for example merge or rebase origin/${branch}), then push again.\n\n${err}`, 409);
  }
  throw new WorktreeError('push_failed', `git push failed: ${err || 'unknown error'}`, 502);
}

export async function repoForge(ctx: AppContext, repoPath: string): Promise<Forge> {
  const override = managedMap(ctx.db).get(repoPath)?.forgeOverride;
  if (override) return override;
  const r = await git(ctx, repoPath, ['remote', 'get-url', 'origin']);
  const host = r.exitCode === 0 ? remoteHost(r.stdout.trim()) : null;
  return inferForge(host, ctx.config.load().gitlabHosts);
}

export function defaultMrText(item: WorkItem, jiraHost: string): { title: string; description: string } {
  const ref = item.jiraKey ?? item.key;
  const host = jiraHost.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const lines = [`Work Item: ${item.key}`];
  if (item.jiraKey && host) lines.push(`Jira: https://${host}/browse/${item.jiraKey}`);
  // Private notes are deliberately not copied: the user can paste what they want to share.
  return { title: `${ref}: ${item.title}`, description: lines.join('\n') };
}

export async function mergeRequestDraft(ctx: AppContext, l: ResolvedLink, item: WorkItem): Promise<MergeRequestDraft> {
  const row = linkRow(ctx, l.id);
  const text = defaultMrText(item, ctx.config.load().jiraHost);
  const remote = await git(ctx, l.repoPath, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${row.branch}`]);
  return {
    ...text,
    sourceBranch: row.branch,
    targetBranch: await baseBranchOf(ctx, l),
    forge: await repoForge(ctx, l.repoPath),
    pushed: remote.exitCode === 0,
    pushBlocked: await protectionReason(ctx, l, row.branch),
  };
}

export async function createMergeRequest(
  ctx: AppContext, l: ResolvedLink, input: { title: string; description: string; draft: boolean },
): Promise<void> {
  const row = linkRow(ctx, l.id);
  if (row.mrRef) throw new WorktreeError('mr_exists', 'A Merge Request is already recorded for this branch.', 409);
  const blocked = await protectionReason(ctx, l, row.branch);
  if (blocked) throw new WorktreeError('protected_branch', blocked, 403);

  const forge = await repoForge(ctx, l.repoPath);
  if (forge === 'unknown') {
    throw new WorktreeError('unknown_forge', 'The forge for this Repository is unknown. Add its GitLab hostname in Settings, or set a forge override on the Repository.', 409);
  }
  const adapter = forge === 'gitlab' ? ctx.glab : ctx.gh;
  const version = await adapter.version();
  if (version === null) throw new WorktreeError('forge_cli_missing', `\`${adapter.cli}\` is not installed. See Setup.`, 503);

  const target = await baseBranchOf(ctx, l);
  if (!target) throw new WorktreeError('no_base_branch', "Could not determine the target branch. Set a base branch for this Repository.", 409);
  const remote = await git(ctx, l.repoPath, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${row.branch}`]);
  if (remote.exitCode !== 0) throw new WorktreeError('not_pushed', 'Push the branch before opening a Merge Request.', 409);

  let created;
  try {
    created = await adapter.createMergeRequest({
      cwd: l.worktreePath, title: input.title, description: input.description,
      sourceBranch: row.branch, targetBranch: target, draft: input.draft,
    });
  } catch (e) {
    if (e instanceof ForgeCliError) throw new WorktreeError('forge_failed', `${adapter.cli} failed: ${e.message}`, 502);
    throw e;
  }
  const now = Date.now();
  ctx.db.db.update(links).set({ mrRef: JSON.stringify({ forge, number: created.number, url: created.url }) }).where(eq(links.id, l.id)).run();
  ctx.db.sqlite.prepare('update work_items set updated_at = ?, last_activity_at = ? where id = ?').run(now, now, l.workItemId);
}
