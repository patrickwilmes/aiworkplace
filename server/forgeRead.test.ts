import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGhAdapter, createGlabAdapter } from './forge.ts';
import {
  countGithubUnresolved, countGitlabUnresolved, githubStatus, gitlabStatus, isSupportedVersion, latestGitlabPipelineId,
  logTail, ParseError, parseGithubOpenMrs, parseGithubPr, parseGithubRuns, parseGithubViewer, parseGitlabMr, parseGitlabOpenMr,
  parseGithubMrActivity, parseGitlabMrActivity, parseGitlabPipeline, parseGitlabViewer, parseJson, worstStatus,
} from './forgeRead.ts';
import { fakeRunner } from './testutil.ts';
import type { ExecResult, Runner } from './exec.ts';

const dir = path.join(import.meta.dirname, 'fixtures');
const fx = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');
const json = (name: string) => JSON.parse(fx(name));

describe('GitLab fixtures', () => {
  it('parses a merge request with its blocking state', () => {
    const mr = parseGitlabMr(json('gitlab-mr.json'), 2);
    expect(mr).toEqual({
      state: 'open', draft: false, title: 'PROJ-9: Add search', url: 'https://git.corp.example/team/app/-/merge_requests/17',
      sourceBranch: 'feature/PROJ-9-add-search', targetBranch: 'main', hasConflicts: false,
      mergeStatus: 'Unresolved discussions', unresolvedThreads: 2, updatedAt: '2026-11-28T09:15:30.123Z',
    });
  });

  it('maps merged, closed, draft and conflict states', () => {
    const base = json('gitlab-mr.json');
    expect(parseGitlabMr({ ...base, state: 'merged' }, null).state).toBe('merged');
    expect(parseGitlabMr({ ...base, state: 'closed' }, null).state).toBe('closed');
    expect(parseGitlabMr({ ...base, state: 'locked' }, null).state).toBe('open');
    expect(parseGitlabMr({ ...base, draft: true }, null).draft).toBe(true);
    expect(parseGitlabMr({ ...base, draft: false, work_in_progress: true }, null).draft).toBe(true);
    const c = parseGitlabMr({ ...base, has_conflicts: false, detailed_merge_status: 'conflict' }, null);
    expect(c).toMatchObject({ hasConflicts: true, mergeStatus: 'Merge conflicts' });
    expect(parseGitlabMr({ ...base, detailed_merge_status: 'some_new_status' }, null).mergeStatus).toBe('some new status');
    expect(parseGitlabMr({ ...base, detailed_merge_status: undefined }, null).mergeStatus).toBeNull();
  });

  it('counts only resolvable, unresolved, non-system discussions', () => {
    expect(countGitlabUnresolved(json('gitlab-discussions.json'))).toBe(2); // a1 and a4
  });

  it('picks the newest pipeline and groups jobs into stages in run order', () => {
    expect(latestGitlabPipelineId(json('gitlab-pipelines.json'))).toBe('7001');
    expect(latestGitlabPipelineId([])).toBeNull();
    const p = parseGitlabPipeline(json('gitlab-pipeline.json'), json('gitlab-jobs.json'));
    expect(p).toMatchObject({ id: '7001', status: 'failed', url: 'https://git.corp.example/team/app/-/pipelines/7001' });
    expect(p.stages.map((s) => [s.name, s.status])).toEqual([['build', 'success'], ['test', 'failed'], ['deploy', 'manual']]);
    const test = p.stages[1]!;
    expect(test.jobs.map((j) => [j.name, j.status, j.allowFailure])).toEqual([['lint', 'failed', true], ['unit', 'failed', false], ['e2e', 'skipped', false]]);
    expect(test.jobs[1]).toMatchObject({ id: '902', url: 'https://git.corp.example/team/app/-/jobs/902' });
  });

  it('strips colours and keeps the tail of a job log', () => {
    const { tail, truncated } = logTail(fx('gitlab-trace.txt'), 4);
    expect(tail.includes(String.fromCharCode(27))).toBe(false);
    expect(tail.split('\n')).toEqual(['  expected 3 to equal 4', '', 'npm ERR! Test failed', 'ERROR: Job failed: exit code 1']);
    expect(truncated).toBe(true);
    expect(logTail('a\nb\n', 10)).toEqual({ tail: 'a\nb', truncated: false });
    expect(logTail('x'.repeat(50), 10, 20)).toMatchObject({ tail: 'x'.repeat(20), truncated: true });
  });
});

describe('GitHub fixtures', () => {
  it('parses a pull request, review decision and head sha', () => {
    const { headSha, ...pr } = parseGithubPr(json('github-pr.json'), 2);
    expect(headSha).toBe('abc123def456');
    expect(pr).toEqual({
      state: 'open', draft: true, title: 'PROJ-9: Add search', url: 'https://github.com/me/app/pull/9',
      sourceBranch: 'feature/PROJ-9-add-search', targetBranch: 'main', hasConflicts: false,
      mergeStatus: 'Changes requested', unresolvedThreads: 2, updatedAt: '2026-11-28T09:15:30Z',
    });
    expect(parseGithubPr({ ...json('github-pr.json'), state: 'MERGED' }, null).state).toBe('merged');
    expect(parseGithubPr({ ...json('github-pr.json'), mergeable: 'CONFLICTING' }, null)).toMatchObject({ hasConflicts: true, mergeStatus: 'Merge conflicts' });
    expect(parseGithubPr({ ...json('github-pr.json'), reviewDecision: '' }, null).mergeStatus).toBe('No conflicts');
  });

  it('counts unresolved, non-outdated review threads', () => {
    expect(countGithubUnresolved(json('github-threads.json'))).toBe(2);
  });

  it('turns each workflow run into a stage with its jobs', () => {
    const p = parseGithubRuns([
      { run: json('github-runs.json')[0], jobs: json('github-run-jobs-111.json') },
      { run: json('github-runs.json')[1], jobs: json('github-run-jobs-222.json') },
    ])!;
    expect(p.status).toBe('failed');
    expect(p.stages.map((s) => [s.name, s.status])).toEqual([['CI', 'failed'], ['Docs', 'running']]);
    expect(p.stages[0]!.jobs.map((j) => [j.id, j.status])).toEqual([['5001', 'success'], ['5002', 'failed'], ['5003', 'skipped']]);
    expect(parseGithubRuns([])).toBeNull();
  });
});

describe('status mapping', () => {
  it('normalises forge statuses', () => {
    expect(['success', 'failed', 'running', 'created', 'waiting_for_resource', 'canceled', 'skipped', 'manual', 'zzz'].map(gitlabStatus))
      .toEqual(['success', 'failed', 'running', 'pending', 'pending', 'canceled', 'skipped', 'manual', 'unknown']);
    const gh = (s: string, c: string) => githubStatus(s, c);
    expect([gh('completed', 'success'), gh('completed', 'failure'), gh('completed', 'timed_out'), gh('completed', 'cancelled'), gh('completed', 'skipped'),
      gh('completed', 'action_required'), gh('in_progress', ''), gh('queued', ''), gh('weird', '')])
      .toEqual(['success', 'failed', 'failed', 'canceled', 'skipped', 'manual', 'running', 'pending', 'unknown']);
  });
  it('the worst status wins, but skipped does not hide success', () => {
    expect(worstStatus(['success', 'failed', 'running'])).toBe('failed');
    expect(worstStatus(['success', 'running'])).toBe('running');
    expect(worstStatus(['success', 'skipped'])).toBe('success');
    expect(worstStatus([])).toBe('unknown');
  });
});

describe('robustness', () => {
  it('reports a clear error for non-JSON and for missing fields', () => {
    expect(() => parseJson('<html>Sign in</html>', 'glab api merge request')).toThrow(/did not return JSON/);
    expect(() => parseGitlabMr({ state: 'opened' }, null)).toThrow(ParseError);
    expect(() => parseGitlabMr('nope', null)).toThrow(/expected a JSON object/);
    expect(() => parseGitlabPipeline({ id: 1 }, { not: 'an array' })).toThrow(/expected a JSON array/);
  });
  it('compares CLI versions against the supported minimum', () => {
    expect(isSupportedVersion('gh', 'gh version 2.97.0 (2026-07-31)')).toBe(true);
    expect(isSupportedVersion('gh', 'gh version 2.39.9')).toBe(false);
    expect(isSupportedVersion('glab', 'glab 1.40.0 (abc)')).toBe(true);
    expect(isSupportedVersion('glab', 'glab 1.39.2')).toBe(false);
    expect(isSupportedVersion('glab', 'glab 2.0.0')).toBe(true);
    expect(isSupportedVersion('glab', 'dev build')).toBeNull();
  });
});

/** A runner that answers by looking at the argv, recording every call. */
function scripted(answer: (cmd: string, args: readonly string[]) => Partial<ExecResult>): Runner & { calls: string[][] } {
  const calls: string[][] = [];
  return { ...fakeRunner(), calls, run: async (cmd, args) => { calls.push([cmd, ...args]); return { stdout: '', stderr: '', exitCode: 0, ...answer(cmd, args) }; } };
}

describe('glab adapter reads (commands and parsing)', () => {
  const answer = (cmd: string, args: readonly string[]): Partial<ExecResult> => {
    const ep = args[1] ?? '';
    if (ep === 'projects/:id/merge_requests/17') return { stdout: fx('gitlab-mr.json') };
    if (ep.startsWith('projects/:id/merge_requests/17/discussions')) return { stdout: fx('gitlab-discussions.json') };
    if (ep === 'projects/:id/merge_requests/17/pipelines') return { stdout: fx('gitlab-pipelines.json') };
    if (ep === 'projects/:id/pipelines/7001') return { stdout: fx('gitlab-pipeline.json') };
    if (ep.startsWith('projects/:id/pipelines/7001/jobs')) return { stdout: fx('gitlab-jobs.json') };
    if (ep === 'projects/:id/jobs/902/trace') return { stdout: fx('gitlab-trace.txt') };
    return { exitCode: 1, stderr: `unexpected ${cmd} ${args.join(' ')}` };
  };

  it('reads the request, review threads and pipeline through `glab api` only', async () => {
    const r = scripted(answer);
    const snap = await createGlabAdapter(r).readMergeRequest('/repo', 17);
    expect(snap.mr).toMatchObject({ state: 'open', unresolvedThreads: 2, mergeStatus: 'Unresolved discussions' });
    expect(snap.pipeline).toMatchObject({ status: 'failed' });
    expect(snap.pipelineError).toBeNull();
    expect(r.calls.every((c) => c[0] === 'glab' && c[1] === 'api')).toBe(true);
    expect(r.calls.some((c) => c.some((a) => /merge$|approve|-X|--method/.test(a)))).toBe(false); // GET only
  });

  it('keeps the request when only the pipeline fails to load', async () => {
    const r = scripted((c, a) => (String(a[1]).includes('/pipelines') ? { exitCode: 1, stderr: '403 Forbidden' } : answer(c, a)));
    const snap = await createGlabAdapter(r).readMergeRequest('/repo', 17);
    expect(snap.mr.title).toBe('PROJ-9: Add search');
    expect(snap.pipeline).toBeNull();
    expect(snap.pipelineError).toContain('403');
  });

  it('fails clearly when the request itself cannot be read or is not JSON', async () => {
    await expect(createGlabAdapter(scripted(() => ({ exitCode: 1, stderr: '404 Not Found' }))).readMergeRequest('/r', 1)).rejects.toThrow('404 Not Found');
    await expect(createGlabAdapter(scripted(() => ({ stdout: '<html>' }))).readMergeRequest('/r', 1)).rejects.toThrow(/did not return JSON/);
  });

  it('returns a null pipeline when the request has none', async () => {
    const r = scripted((c, a) => (String(a[1]).endsWith('/pipelines') ? { stdout: '[]' } : answer(c, a)));
    expect((await createGlabAdapter(r).readMergeRequest('/r', 17)).pipeline).toBeNull();
  });

  it('reads a job log tail', async () => {
    const log = await createGlabAdapter(scripted(answer)).readJobLog('/repo', '902', 3);
    expect(log.tail.split('\n')).toEqual(['', 'npm ERR! Test failed', 'ERROR: Job failed: exit code 1']);
  });
});

describe('gh adapter reads (commands and parsing)', () => {
  const answer = (_cmd: string, args: readonly string[]): Partial<ExecResult> => {
    const a = args.join(' ');
    if (a.startsWith('pr view 9 --json')) return { stdout: fx('github-pr.json') };
    if (a.startsWith('api graphql')) return { stdout: fx('github-threads.json') };
    if (a.startsWith('run list --commit abc123def456')) return { stdout: fx('github-runs.json') };
    if (a === 'run view 111 --json jobs') return { stdout: fx('github-run-jobs-111.json') };
    if (a === 'run view 222 --json jobs') return { stdout: fx('github-run-jobs-222.json') };
    if (a === 'run view --job 5002 --log') return { stdout: 'build\tstep\tline1\nbuild\tstep\tFAILED\n' };
    return { exitCode: 1, stderr: `unexpected gh ${a}` };
  };

  it('reads the pull request, threads and workflow runs for its head commit', async () => {
    const r = scripted(answer);
    const snap = await createGhAdapter(r).readMergeRequest('/repo', 9);
    expect(snap.mr).toMatchObject({ draft: true, unresolvedThreads: 2, mergeStatus: 'Changes requested' });
    expect(snap.pipeline!.stages.map((s) => s.name)).toEqual(['CI', 'Docs']);
    const graphql = r.calls.find((c) => c[1] === 'api')!;
    expect(graphql[4]).toContain('{owner}'); // gh substitutes the placeholders from the repo
    expect(graphql[4]).toContain('pullRequest(number: 9)');
    expect(r.calls.every((c) => c[0] === 'gh')).toBe(true);
    expect(r.calls.some((c) => c.includes('merge') || c.includes('-X') || c.includes('--method'))).toBe(false);
  });

  it('degrades when threads or runs are unavailable', async () => {
    const r = scripted((c, a) => (a[0] === 'api' ? { exitCode: 1, stderr: 'graphql error' } : a[0] === 'run' ? { exitCode: 1, stderr: 'no runs scope' } : answer(c, a)));
    const snap = await createGhAdapter(r).readMergeRequest('/repo', 9);
    expect(snap.mr.unresolvedThreads).toBeNull();
    expect(snap.pipeline).toBeNull();
    expect(snap.pipelineError).toContain('no runs scope');
  });

  it('reads a job log tail', async () => {
    const log = await createGhAdapter(scripted(answer)).readJobLog('/repo', '5002', 5);
    expect(log.tail).toContain('FAILED');
  });
});

describe('open Merge Request discovery parsers', () => {
  it('parses GitLab merge requests with their commit authors and the signed-in account', () => {
    expect(parseGitlabViewer(json('gitlab-user.json'))).toEqual({ login: 'me', emails: ['me@example.com', '12-me@users.noreply.example.com'] });
    const mr = parseGitlabOpenMr(json('gitlab-open-mrs.json')[0], json('gitlab-mr-commits.json'));
    expect(mr).toEqual({
      number: 21, title: 'PROJ-5: Rework search', url: 'https://git.corp.example/team/app/-/merge_requests/21', draft: true,
      sourceBranch: 'feature/PROJ-5-search', updatedAt: '2026-11-28T09:15:30.123Z', authorLogin: 'someone', assigneeLogins: ['me'],
      commits: [{ authorEmails: ['someone@example.com'], message: 'Add index' }, { authorEmails: ['me@example.com'], message: 'Fix typo' }],
    });
  });

  it('parses GitHub pull requests and the signed-in account', () => {
    expect(parseGithubViewer(json('github-user.json'))).toEqual({ login: 'me', emails: ['me@example.com'] });
    const prs = parseGithubOpenMrs(json('github-open-prs.json'));
    expect(prs.map((p) => [p.number, p.authorLogin, p.assigneeLogins, p.draft])).toEqual([[7, 'me', ['someone'], false], [8, 'other', ['me'], true]]);
    expect(prs[0]!.commits).toEqual([{ authorEmails: ['me@example.com'], message: 'Dark theme' }]);
  });

  it('rejects unexpected shapes', () => {
    expect(() => parseGithubOpenMrs({})).toThrow(ParseError);
    expect(() => parseGitlabViewer([])).toThrow(ParseError);
  });

  it('lists through read-only `glab api` calls', async () => {
    const r = scripted((_c, args) => {
      const ep = String(args[1]);
      if (ep === 'user') return { stdout: fx('gitlab-user.json') };
      if (ep.startsWith('projects/:id/merge_requests?state=opened')) return { stdout: fx('gitlab-open-mrs.json') };
      if (ep.startsWith('projects/:id/merge_requests/21/commits')) return { stdout: fx('gitlab-mr-commits.json') };
      return { exitCode: 1, stderr: `unexpected ${args.join(' ')}` };
    });
    const out = await createGlabAdapter(r).listOpenMergeRequests('/repo', '2026-09-01T00:00:00.000Z');
    expect(out.mergeRequests.map((m) => m.number)).toEqual([21]);
    expect(r.calls.some((c) => c.join(' ').includes('updated_after=2026-09-01T00%3A00%3A00.000Z'))).toBe(true);
    expect(r.calls.every((c) => c[0] === 'glab' && c[1] === 'api' && !c.includes('-X'))).toBe(true);
  });

  it('lists through `gh pr list` and fails clearly when the CLI errors', async () => {
    const prs = JSON.parse(fx('github-open-prs.json')) as Array<{ number: number; commits: unknown }>;
    const r = scripted((_c, args) => {
      if (args[0] === 'api') return { stdout: fx('github-user.json') };
      if (args[1] === 'view') {
        const pr = prs.find((p) => String(p.number) === args[2]);
        return { stdout: JSON.stringify({ commits: pr?.commits ?? [] }) };
      }
      return { stdout: JSON.stringify(prs.map(({ commits: _c2, ...rest }) => rest)) };
    });
    const out = await createGhAdapter(r).listOpenMergeRequests('/repo', '2026-09-01T00:00:00.000Z');
    expect(out.mergeRequests).toHaveLength(2);
    expect(out.mergeRequests.some((m) => m.commits.length > 0)).toBe(true);
    expect(r.calls.find((c) => c[1] === 'pr' && c[2] === 'list')!.join(',')).not.toContain('commits');
    expect(r.calls.find((c) => c[1] === 'pr' && c[2] === 'list')!.join(' ')).toContain('updated:>=2026-09-01');
    await expect(createGhAdapter(scripted(() => ({ exitCode: 1, stderr: 'not logged in' }))).listOpenMergeRequests('/r', '2026-09-01T00:00:00Z')).rejects.toThrow('not logged in');
  });
});

describe('Merge Request activity parsers', () => {
  const since = Date.parse('2026-12-02T12:00:00Z');

  it('reads GitLab events and user notes in the window, skipping system notes', () => {
    const a = parseGitlabMrActivity(
      { title: 'T', web_url: 'u', created_at: '2026-11-01T00:00:00Z', merged_at: '2026-12-03T08:00:00Z', closed_at: null },
      [
        { system: false, author: { username: 'bob' }, created_at: '2026-12-03T07:00:00Z', body: 'rename' },
        { system: false, author: { username: 'me' }, created_at: '2026-12-03T07:30:00Z', body: 'done' },
        { system: true, author: { username: 'me' }, created_at: '2026-12-03T07:31:00Z', body: 'added 1 commit' },
        { system: false, author: { username: 'bob' }, created_at: '2026-11-20T00:00:00Z', body: 'old' },
      ],
      'me', since,
    );
    expect(a).toMatchObject({ opened: false, merged: true, closed: false, lastAt: Date.parse('2026-12-03T08:00:00Z') });
    expect(a.comments).toEqual([{ author: 'bob', own: false, body: 'rename' }, { author: 'me', own: true, body: 'done' }]);
  });

  it('reads GitHub events, comments, reviews and inline comments in the window', () => {
    const a = parseGithubMrActivity(
      {
        title: 'T', url: 'u', createdAt: '2026-12-03T01:00:00Z', mergedAt: null, closedAt: null,
        comments: [{ author: { login: 'bob' }, createdAt: '2026-12-03T02:00:00Z', body: 'hi' }],
        reviews: [{ author: { login: 'bob' }, submittedAt: '2026-12-03T03:00:00Z', body: '' }],
      },
      [{ user: { login: 'me' }, created_at: '2026-12-03T04:00:00Z', body: 'fixed' }],
      'me', since,
    );
    expect(a).toMatchObject({ opened: true, merged: false, closed: false });
    expect(a.comments).toEqual([{ author: 'bob', own: false, body: 'hi' }, { author: 'me', own: true, body: 'fixed' }]);
  });
});
