/**
 * Pure parsers for `glab api` (GitLab REST JSON) and `gh ... --json` output. Kept free of process
 * spawning so they can be tested against recorded fixtures; see server/fixtures/.
 */
import type { CiStatus, MergeRequestInfo, PipelineInfo, PipelineJob } from '../shared/schemas.ts';
import type { ForgeViewer, MergeRequestActivity, OpenMergeRequest } from './forge.ts';

export class ParseError extends Error {}

type Json = Record<string, unknown>;
const obj = (v: unknown, what: string): Json => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json;
  throw new ParseError(`${what}: expected a JSON object`);
};
const arr = (v: unknown, what: string): Json[] => {
  if (Array.isArray(v)) return v.map((x) => obj(x, what));
  throw new ParseError(`${what}: expected a JSON array`);
};
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const need = (v: unknown, what: string): string => {
  const s = str(v);
  if (s === null) throw new ParseError(`missing ${what}`);
  return s;
};

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ParseError(`${what} did not return JSON (unsupported CLI version or an error page?): ${text.trim().slice(0, 120)}`);
  }
}

const GITLAB_STATUS: Record<string, CiStatus> = {
  success: 'success', passed: 'success', failed: 'failed', running: 'running', canceled: 'canceled', canceling: 'canceled',
  skipped: 'skipped', manual: 'manual', created: 'pending', pending: 'pending', preparing: 'pending',
  waiting_for_resource: 'pending', scheduled: 'pending',
};
export const gitlabStatus = (s: unknown): CiStatus => GITLAB_STATUS[String(s)] ?? 'unknown';

export function githubStatus(status: unknown, conclusion: unknown): CiStatus {
  const st = String(status ?? '').toLowerCase();
  const c = String(conclusion ?? '').toLowerCase();
  if (st === 'completed') {
    if (c === 'success' || c === 'neutral') return 'success';
    if (c === 'failure' || c === 'timed_out' || c === 'startup_failure') return 'failed';
    if (c === 'cancelled') return 'canceled';
    if (c === 'skipped') return 'skipped';
    if (c === 'action_required') return 'manual';
    return 'unknown';
  }
  if (st === 'in_progress') return 'running';
  if (['queued', 'waiting', 'pending', 'requested'].includes(st)) return 'pending';
  return 'unknown';
}

const SEVERITY: CiStatus[] = ['failed', 'running', 'pending', 'manual', 'canceled', 'unknown', 'success', 'skipped'];
/** The worst status wins; skipped/manual jobs do not hide a green stage. */
export function worstStatus(statuses: CiStatus[]): CiStatus {
  if (!statuses.length) return 'unknown';
  return [...statuses].sort((a, b) => SEVERITY.indexOf(a) - SEVERITY.indexOf(b))[0]!;
}

const MERGE_LABELS: Record<string, string> = {
  mergeable: 'Ready to merge', not_approved: 'Approval required', discussions_not_resolved: 'Unresolved discussions',
  ci_must_pass: 'Pipeline must pass', ci_still_running: 'Pipeline running', draft_status: 'Draft', conflict: 'Merge conflicts',
  need_rebase: 'Needs a rebase', checking: 'Checking', unchecked: 'Not checked yet', blocked_status: 'Blocked',
  external_status_checks: 'External checks pending', not_open: 'Not open',
};

// ---------------- GitLab ----------------

export function parseGitlabMr(json: unknown, unresolvedThreads: number | null): MergeRequestInfo {
  const m = obj(json, 'merge request');
  const state = need(m.state, 'state');
  const detailed = str(m.detailed_merge_status);
  return {
    state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : 'open',
    draft: m.draft === true || m.work_in_progress === true,
    title: need(m.title, 'title'),
    url: need(m.web_url, 'web_url'),
    sourceBranch: need(m.source_branch, 'source_branch'),
    targetBranch: need(m.target_branch, 'target_branch'),
    hasConflicts: m.has_conflicts === true || detailed === 'conflict',
    mergeStatus: detailed ? (MERGE_LABELS[detailed] ?? detailed.replace(/_/g, ' ')) : null,
    unresolvedThreads,
    updatedAt: str(m.updated_at),
  };
}

/** Counts discussions that are resolvable, unresolved and not system notes. */
export function countGitlabUnresolved(json: unknown): number {
  return arr(json, 'discussions').filter((d) => {
    const notes = Array.isArray(d.notes) ? (d.notes as Json[]) : [];
    return notes.some((n) => n.resolvable === true && n.resolved !== true && n.system !== true);
  }).length;
}

export function latestGitlabPipelineId(json: unknown): string | null {
  const first = arr(json, 'pipelines')[0];
  return first && (typeof first.id === 'number' || typeof first.id === 'string') ? String(first.id) : null;
}

export function parseGitlabPipeline(pipelineJson: unknown, jobsJson: unknown): PipelineInfo {
  const p = obj(pipelineJson, 'pipeline');
  // Stages run in order of their earliest job; sort by id so we do not depend on the API's ordering.
  const jobs = arr(jobsJson, 'jobs').sort((a, b) => Number(a.id) - Number(b.id));
  const order: string[] = [];
  const byStage = new Map<string, PipelineJob[]>();
  for (const j of jobs) {
    const stage = str(j.stage) ?? 'jobs';
    if (!byStage.has(stage)) { byStage.set(stage, []); order.push(stage); }
    byStage.get(stage)!.push({
      id: String(j.id), name: need(j.name, 'job name'), status: gitlabStatus(j.status),
      url: str(j.web_url), allowFailure: j.allow_failure === true,
    });
  }
  return {
    id: String(p.id),
    status: gitlabStatus(p.status),
    url: str(p.web_url),
    stages: order.map((name) => {
      const js = byStage.get(name)!;
      return { name, status: worstStatus(js.map((j) => j.status)), jobs: js };
    }),
  };
}

// ---------------- GitHub ----------------

export function parseGithubPr(json: unknown, unresolvedThreads: number | null): MergeRequestInfo & { headSha: string | null } {
  const p = obj(json, 'pull request');
  const state = need(p.state, 'state').toUpperCase();
  const mergeable = str(p.mergeable)?.toUpperCase() ?? null;
  const review = str(p.reviewDecision)?.toUpperCase() ?? '';
  const mergeStatus =
    mergeable === 'CONFLICTING' ? 'Merge conflicts'
    : review === 'CHANGES_REQUESTED' ? 'Changes requested'
    : review === 'REVIEW_REQUIRED' ? 'Review required'
    : review === 'APPROVED' ? 'Approved'
    : mergeable === 'MERGEABLE' ? 'No conflicts' : null;
  return {
    state: state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open',
    draft: p.isDraft === true,
    title: need(p.title, 'title'),
    url: need(p.url, 'url'),
    sourceBranch: need(p.headRefName, 'headRefName'),
    targetBranch: need(p.baseRefName, 'baseRefName'),
    hasConflicts: mergeable === 'CONFLICTING',
    mergeStatus,
    unresolvedThreads,
    updatedAt: str(p.updatedAt),
    headSha: str(p.headRefOid),
  };
}

export function countGithubUnresolved(json: unknown): number {
  const data = obj(obj(json, 'graphql').data, 'graphql data');
  const pr = obj(obj(data.repository, 'repository').pullRequest, 'pullRequest');
  const threads = obj(pr.reviewThreads, 'reviewThreads');
  return arr(threads.nodes, 'threads').filter((t) => t.isResolved !== true && t.isOutdated !== true).length;
}

/** GitHub has workflows rather than stages: each workflow run becomes a stage of its jobs. */
export function parseGithubRuns(runs: Array<{ run: unknown; jobs: unknown }>): PipelineInfo | null {
  if (!runs.length) return null;
  const stages = runs.map(({ run, jobs }) => {
    const r = obj(run, 'run');
    const jobList = arr(obj(jobs, 'run jobs').jobs, 'jobs').map((j): PipelineJob => ({
      id: String(j.databaseId), name: need(j.name, 'job name'), status: githubStatus(j.status, j.conclusion), url: str(j.url), allowFailure: false,
    }));
    return { name: str(r.workflowName) ?? str(r.name) ?? 'workflow', status: githubStatus(r.status, r.conclusion), jobs: jobList, url: str(r.url), id: String(r.databaseId) };
  });
  const status = worstStatus(stages.map((s) => s.status));
  return { id: stages.map((s) => s.id).join(','), status, url: stages[0]?.url ?? null, stages: stages.map(({ name, status: st, jobs }) => ({ name, status: st, jobs })) };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

/** Last `lines` lines of a CI log with colour codes stripped, bounded in size. */
export function logTail(raw: string, lines = 80, maxChars = 20_000): { tail: string; truncated: boolean } {
  const all = raw.replace(ANSI, '').replace(/\r\n?/g, '\n').split('\n');
  while (all.length && all[all.length - 1] === '') all.pop();
  let tail = all.slice(-lines).join('\n');
  let truncated = all.length > lines;
  if (tail.length > maxChars) { tail = tail.slice(-maxChars); truncated = true; }
  return { tail, truncated };
}

// ---------------- Supported CLI versions (shown in Setup) ----------------

export const SUPPORTED_VERSIONS = { glab: '1.40.0', gh: '2.40.0' } as const;

export function parseVersion(output: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(output);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isSupportedVersion(cli: 'glab' | 'gh', output: string): boolean | null {
  const v = parseVersion(output);
  if (!v) return null;
  const min = parseVersion(SUPPORTED_VERSIONS[cli])!;
  for (let i = 0; i < 3; i++) {
    if (v[i]! !== min[i]!) return v[i]! > min[i]!;
  }
  return true;
}

// ---------------- Open Merge Request discovery ----------------

const loginList = (v: unknown, key: string): string[] =>
  (Array.isArray(v) ? v : []).map((x) => str((x as Json | null)?.[key])).filter((x): x is string => !!x);

export function parseGitlabViewer(json: unknown): ForgeViewer {
  const u = obj(json, 'user');
  const emails = [u.email, u.commit_email, u.public_email].map(str).filter((e): e is string => !!e && e.includes('@'));
  return { login: need(u.username, 'username'), emails: [...new Set(emails)] };
}

export function parseGithubViewer(json: unknown): ForgeViewer {
  const u = obj(json, 'user');
  const email = str(u.email);
  return { login: need(u.login, 'login'), emails: email ? [email] : [] };
}

export function parseGitlabOpenMr(mrJson: unknown, commitsJson: unknown): OpenMergeRequest {
  const m = obj(mrJson, 'merge request');
  return {
    number: Number(m.iid),
    title: need(m.title, 'title'),
    url: need(m.web_url, 'web_url'),
    draft: m.draft === true || m.work_in_progress === true,
    sourceBranch: need(m.source_branch, 'source_branch'),
    updatedAt: need(m.updated_at, 'updated_at'),
    authorLogin: need(obj(m.author, 'author').username, 'author username'),
    assigneeLogins: [...loginList(m.assignees, 'username'), ...loginList(m.reviewers, 'username')],
    commits: arr(commitsJson, 'commits').map((c) => ({ authorEmails: [str(c.author_email)].filter((e): e is string => !!e), message: str(c.title) ?? '' })),
  };
}

export function parseGithubOpenMrs(json: unknown, commitsByNumber?: Map<number, unknown>): OpenMergeRequest[] {
  return arr(json, 'pull requests').map((p) => {
    const number = Number(p.number);
    const fetchedCommits = commitsByNumber?.get(number);
    const rawCommits = Array.isArray(fetchedCommits) ? fetchedCommits : Array.isArray(p.commits) ? p.commits : [];
    return {
      number,
      title: need(p.title, 'title'),
      url: need(p.url, 'url'),
      draft: p.isDraft === true,
      sourceBranch: need(p.headRefName, 'headRefName'),
      updatedAt: need(p.updatedAt, 'updatedAt'),
      authorLogin: need(obj(p.author, 'author').login, 'author login'),
      assigneeLogins: [...loginList(p.assignees, 'login'), ...loginList(p.reviewRequests, 'login')],
      commits: rawCommits.map((c) => {
        const commit = obj(c, 'commit');
        const emails = (Array.isArray(commit.authors) ? commit.authors : []).map((a) => str((a as Json | null)?.email)).filter((e): e is string => !!e);
        return { authorEmails: emails, message: str(commit.messageHeadline) ?? '' };
      }),
    };
  });
}

// ---------------- Merge Request activity in a window ----------------

const at = (v: unknown): number => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

function activity(title: string, url: string, times: { opened: number; merged: number; closed: number }, comments: Array<{ author: string; at: number; body: string }>, viewer: string, since: number): MergeRequestActivity {
  const inWindow = comments.filter((c) => c.at >= since && c.body.trim());
  return {
    title, url,
    opened: times.opened >= since,
    merged: times.merged >= since,
    closed: times.closed >= since && times.merged < since,
    comments: inWindow.map((c) => ({ author: c.author, own: c.author === viewer, body: c.body.trim() })),
    lastAt: Math.max(0, ...Object.values(times).filter((t) => t >= since), ...inWindow.map((c) => c.at)),
  };
}

/** `merge request` JSON plus its notes (REST). System notes ("added 1 commit") are not review comments. */
export function parseGitlabMrActivity(mrJson: unknown, notesJson: unknown, viewerLogin: string, since: number): MergeRequestActivity {
  const m = obj(mrJson, 'merge request');
  const comments = arr(notesJson, 'notes').filter((n) => n.system !== true).map((n) => ({
    author: str(obj(n.author, 'note author').username) ?? 'unknown', at: at(n.created_at), body: str(n.body) ?? '',
  }));
  return activity(
    need(m.title, 'title'), need(m.web_url, 'web_url'),
    { opened: at(m.created_at), merged: at(m.merged_at), closed: at(m.closed_at) },
    comments, viewerLogin, since,
  );
}

/** `gh pr view --json ...` plus the inline review comments from the REST API. */
export function parseGithubMrActivity(prJson: unknown, inlineJson: unknown, viewerLogin: string, since: number): MergeRequestActivity {
  const p = obj(prJson, 'pull request');
  const named = (list: unknown, when: string, user: string) => arr(Array.isArray(list) ? list : [], 'comments').map((c) => ({
    author: str(obj(c[user] ?? {}, 'author').login) ?? 'unknown', at: at(c[when]), body: str(c.body) ?? '',
  }));
  const comments = [
    ...named(p.comments, 'createdAt', 'author'),
    ...named(p.reviews, 'submittedAt', 'author'),
    ...named(inlineJson, 'created_at', 'user'),
  ];
  return activity(
    need(p.title, 'title'), need(p.url, 'url'),
    { opened: at(p.createdAt), merged: at(p.mergedAt), closed: at(p.closedAt) },
    comments, viewerLogin, since,
  );
}
