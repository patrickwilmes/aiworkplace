import type { Runner } from './exec.ts';
import { ExecError } from './exec.ts';
import type { MergeRequestInfo, PipelineInfo } from '../shared/schemas.ts';
import {
  countGithubUnresolved, countGitlabUnresolved, latestGitlabPipelineId, logTail, ParseError, parseGithubOpenMrs, parseGithubPr,
  parseGithubMrActivity, parseGithubRuns, parseGithubViewer, parseGitlabMr, parseGitlabMrActivity, parseGitlabOpenMr, parseGitlabPipeline,
  parseGitlabViewer, parseJson,
} from './forgeRead.ts';

export interface AuthStatus {
  ok: boolean;
  detail: string;
}

export interface CreateMergeRequestInput {
  /** Repository checkout to run in (its `origin` identifies the project). */
  cwd: string;
  title: string;
  description: string;
  sourceBranch: string;
  targetBranch: string;
  draft: boolean;
}

export interface MergeRequestSnapshot {
  mr: MergeRequestInfo;
  pipeline: PipelineInfo | null;
  /** Set when the request was readable but its pipeline was not. */
  pipelineError: string | null;
}

export interface CreatedMergeRequest {
  /** Forge-local number (GitLab iid / GitHub PR number). */
  number: number;
  url: string;
}

/**
 * Adapter over a forge CLI. Deliberately has no way to merge, approve or close anything:
 * this app only ever opens and reads Merge Requests.
 *
 Everything that talks to glab/gh goes through this so tests use fakes. */
export interface ForgeAdapter {
  readonly cli: 'glab' | 'gh';
  version(): Promise<string | null>; // null = not installed
  authStatus(hosts?: readonly string[]): Promise<AuthStatus>;
  createMergeRequest(input: CreateMergeRequestInput): Promise<CreatedMergeRequest>;
  /** Read-only: request state, waiting review threads, and the latest pipeline. */
  readMergeRequest(cwd: string, number: number): Promise<MergeRequestSnapshot>;
  /** Read-only: open Merge Requests updated since `updatedAfter` (ISO), with commits, and the signed-in account. */
  listOpenMergeRequests(cwd: string, updatedAfter: string): Promise<OpenMergeRequestListing>;
  /** Read-only: whether the request was opened, merged or closed since `since` (epoch ms), and the review comments posted or received since then. */
  readMergeRequestActivity(cwd: string, number: number, since: number): Promise<MergeRequestActivity>;
  /** Read-only: the tail of a CI job's log. */
  readJobLog(cwd: string, jobId: string, lines?: number): Promise<{ tail: string; truncated: boolean }>;
}

/** What happened to one Merge Request inside a time window. Read live and never stored (ADR 0003). */
export interface MergeRequestActivity {
  title: string;
  url: string;
  opened: boolean;
  merged: boolean;
  closed: boolean;
  /** Review comments created in the window; `own` when the signed-in user wrote it, else received. */
  comments: Array<{ author: string; own: boolean; body: string }>;
  /** Latest in-window event time (epoch ms), 0 when nothing happened. */
  lastAt: number;
}

export interface ForgeViewer {
  login: string;
  /** Account emails known to the Forge (may be empty: gh hides private emails). */
  emails: string[];
}

/** An open Merge Request as the Forge reports it, before any classification. */
export interface OpenMergeRequest {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  sourceBranch: string;
  updatedAt: string;
  authorLogin: string;
  /** Logins of assignees and requested reviewers. */
  assigneeLogins: string[];
  commits: Array<{ authorEmails: string[]; message: string }>;
}

export interface OpenMergeRequestListing {
  viewer: ForgeViewer;
  mergeRequests: OpenMergeRequest[];
}

export class ForgeCliError extends Error {}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim())?.trim() ?? '';

function cliAdapter(cli: 'glab' | 'gh', runner: Runner): ForgeAdapter {
  return {
    cli,
    async version() {
      try {
        const r = await runner.run(cli, ['--version'], { timeoutMs: 10_000 });
        return r.exitCode === 0 ? firstLine(r.stdout) : null;
      } catch (e) {
        if (e instanceof ExecError && e.kind === 'spawn') return null;
        throw e;
      }
    },
    async authStatus(hosts = []) {
      const targets = cli === 'glab' && hosts.length ? hosts : [undefined];
      const failures: string[] = [];
      for (const host of targets) {
        const args = ['auth', 'status', ...(host ? ['--hostname', host] : [])];
        try {
          const r = await runner.run(cli, args, { timeoutMs: 15_000 });
          if (r.exitCode !== 0) failures.push(host ? `${host}: not logged in` : 'not logged in');
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
        }
      }
      return failures.length
        ? { ok: false, detail: failures.join('; ') }
        : { ok: true, detail: targets[0] ? `Logged in to ${targets.join(', ')}` : 'Logged in' };
    },
    async readMergeRequest(cwd, number) {
      const call = async (args: string[]) => {
        const r = await runner.run(cli, args, { cwd, timeoutMs: 45_000, maxBuffer: 32 * 1024 * 1024 });
        if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
        return r.stdout;
      };
      const json = async (args: string[], what: string) => parseJson(await call(args), what);
      try {
        return cli === 'glab' ? await readGitlab(json, number) : await readGithub(json, number);
      } catch (e) {
        if (e instanceof ParseError) throw new ForgeCliError(`${cli}: ${e.message}`);
        throw e;
      }
    },
    async listOpenMergeRequests(cwd, updatedAfter) {
      const call = async (args: string[], what: string) => {
        const r = await runner.run(cli, args, { cwd, timeoutMs: 60_000, maxBuffer: 32 * 1024 * 1024 });
        if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
        return parseJson(r.stdout, what);
      };
      try {
        if (cli === 'glab') {
          const viewer = parseGitlabViewer(await call(['api', 'user'], 'glab api user'));
          const list = await call(
            ['api', `projects/:id/merge_requests?state=opened&scope=all&per_page=100&updated_after=${encodeURIComponent(updatedAfter)}`],
            'glab api merge requests',
          );
          const rows = Array.isArray(list) ? list : [];
          const mergeRequests = await Promise.all(rows.map(async (row) => {
            const iid = (row as { iid?: unknown }).iid;
            const commits = await call(['api', `projects/:id/merge_requests/${String(iid)}/commits?per_page=100`], 'glab api commits');
            return parseGitlabOpenMr(row, commits);
          }));
          return { viewer, mergeRequests };
        }
        const viewer = parseGithubViewer(await call(['api', 'user'], 'gh api user'));
        const fields = 'number,title,url,isDraft,headRefName,updatedAt,author,assignees,reviewRequests';
        const list = await call(['pr', 'list', '--state', 'open', '--limit', '100', '--search', `updated:>=${updatedAfter.slice(0, 10)}`, '--json', fields], 'gh pr list');
        const commitsByNumber = new Map<number, unknown>();
        await Promise.all((Array.isArray(list) ? list : []).map(async (row) => {
          const number = Number((row as { number?: unknown }).number);
          const view = await call(['pr', 'view', String(number), '--json', 'commits'], 'gh pr view');
          commitsByNumber.set(number, (view as { commits?: unknown } | null)?.commits);
        }));
        return { viewer, mergeRequests: parseGithubOpenMrs(list, commitsByNumber) };
      } catch (e) {
        if (e instanceof ParseError) throw new ForgeCliError(`${cli}: ${e.message}`);
        throw e;
      }
    },
    async readMergeRequestActivity(cwd, number, since) {
      const call = async (args: string[], what: string) => {
        const r = await runner.run(cli, args, { cwd, timeoutMs: 45_000, maxBuffer: 32 * 1024 * 1024 });
        if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
        return parseJson(r.stdout, what);
      };
      try {
        if (cli === 'glab') {
          const viewer = parseGitlabViewer(await call(['api', 'user'], 'glab api user'));
          const base = `projects/:id/merge_requests/${number}`;
          const mr = await call(['api', base], 'glab api merge request');
          const notes = await call(['api', `${base}/notes?per_page=100&sort=desc&order_by=created_at`], 'glab api notes');
          return parseGitlabMrActivity(mr, notes, viewer.login, since);
        }
        const viewer = parseGithubViewer(await call(['api', 'user'], 'gh api user'));
        const pr = await call(['pr', 'view', String(number), '--json', 'title,url,createdAt,mergedAt,closedAt,comments,reviews'], 'gh pr view');
        const inline = await call(['api', `repos/{owner}/{repo}/pulls/${number}/comments?per_page=100`], 'gh api pull comments');
        return parseGithubMrActivity(pr, inline, viewer.login, since);
      } catch (e) {
        if (e instanceof ParseError) throw new ForgeCliError(`${cli}: ${e.message}`);
        throw e;
      }
    },
    async readJobLog(cwd, jobId, lines = 80) {
      const args = cli === 'glab' ? ['api', `projects/:id/jobs/${jobId}/trace`] : ['run', 'view', '--job', jobId, '--log'];
      const r = await runner.run(cli, args, { cwd, timeoutMs: 60_000, maxBuffer: 64 * 1024 * 1024 });
      if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
      return logTail(r.stdout, lines);
    },
    async createMergeRequest(i) {
      const args =
        cli === 'glab'
          ? ['mr', 'create', '--title', i.title, '--description', i.description, '--source-branch', i.sourceBranch,
             '--target-branch', i.targetBranch, '--yes', ...(i.draft ? ['--draft'] : [])]
          : ['pr', 'create', '--title', i.title, '--body', i.description, '--head', i.sourceBranch,
             '--base', i.targetBranch, ...(i.draft ? ['--draft'] : [])];
      const r = await runner.run(cli, args, { cwd: i.cwd, timeoutMs: 60_000 });
      if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
      const url = /https?:\/\/\S+/.exec(r.stdout)?.[0]?.replace(/[)>.,]+$/, '');
      const m = url && (cli === 'glab' ? /\/merge_requests\/(\d+)/ : /\/pull\/(\d+)/).exec(url);
      if (!url || !m) throw new ForgeCliError(`${cli} did not report the new request's URL: ${r.stdout.trim().slice(0, 200)}`);
      return { number: Number(m[1]), url };
    },
  };
}

export const createGlabAdapter = (runner: Runner) => cliAdapter('glab', runner);
export const createGhAdapter = (runner: Runner) => cliAdapter('gh', runner);

type JsonCall = (args: string[], what: string) => Promise<unknown>;

async function readGitlab(json: JsonCall, n: number): Promise<MergeRequestSnapshot> {
  const base = `projects/:id/merge_requests/${n}`;
  const raw = await json(['api', base], 'glab api merge request');
  let unresolved: number | null = null;
  try {
    unresolved = countGitlabUnresolved(await json(['api', `${base}/discussions?per_page=100`], 'glab api discussions'));
  } catch { /* review threads are best-effort */ }
  const mr = parseGitlabMr(raw, unresolved);
  try {
    const id = latestGitlabPipelineId(await json(['api', `${base}/pipelines`], 'glab api pipelines'));
    if (!id) return { mr, pipeline: null, pipelineError: null };
    const [p, jobs] = await Promise.all([
      json(['api', `projects/:id/pipelines/${id}`], 'glab api pipeline'),
      json(['api', `projects/:id/pipelines/${id}/jobs?per_page=100`], 'glab api jobs'),
    ]);
    return { mr, pipeline: parseGitlabPipeline(p, jobs), pipelineError: null };
  } catch (e) {
    return { mr, pipeline: null, pipelineError: e instanceof Error ? e.message : String(e) };
  }
}

async function readGithub(json: JsonCall, n: number): Promise<MergeRequestSnapshot> {
  const fields = 'state,isDraft,title,url,headRefName,baseRefName,headRefOid,mergeable,reviewDecision,updatedAt';
  const raw = await json(['pr', 'view', String(n), '--json', fields], 'gh pr view');
  let unresolved: number | null = null;
  try {
    const query = `query { repository(owner: "{owner}", name: "{repo}") { pullRequest(number: ${n}) { reviewThreads(first: 100) { nodes { isResolved isOutdated } } } } }`;
    unresolved = countGithubUnresolved(await json(['api', 'graphql', '-f', `query=${query}`], 'gh api graphql'));
  } catch { /* review threads are best-effort */ }
  const { headSha, ...mr } = parseGithubPr(raw, unresolved);
  try {
    if (!headSha) return { mr, pipeline: null, pipelineError: null };
    const list = (await json(['run', 'list', '--commit', headSha, '--limit', '6', '--json', 'databaseId,status,conclusion,url,workflowName'], 'gh run list')) as unknown[];
    const runs = await Promise.all(
      (Array.isArray(list) ? list : []).map(async (run) => ({
        run,
        jobs: await json(['run', 'view', String((run as { databaseId: number }).databaseId), '--json', 'jobs'], 'gh run view'),
      })),
    );
    return { mr, pipeline: parseGithubRuns(runs), pipelineError: null };
  } catch (e) {
    return { mr, pipeline: null, pipelineError: e instanceof Error ? e.message : String(e) };
  }
}
