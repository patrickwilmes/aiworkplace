/**
 * Files in-app Feedback as a GitHub issue through the REST API (ADR 0002). Write-only: the one
 * HTTP call creates an issue and nothing is read back.
 */

export class FeedbackError extends Error {
  constructor(
    message: string,
    readonly kind: 'token_missing' | 'token_rejected' | 'repo_unknown' | 'network' | 'github',
  ) {
    super(message);
    this.name = 'FeedbackError';
  }
}

export type FetchLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>;

export const FEEDBACK_FOOTER = '---\n_Filed from in-app Feedback._';

export function feedbackLabels(bug: boolean): string[] {
  return bug ? ['bug', 'ready-for-agent'] : ['needs-triage'];
}

export function feedbackBody(description: string): string {
  return `${description}\n\n${FEEDBACK_FOOTER}`;
}

/** Extracts "owner/repo" from a github.com https, ssh:// or scp-like remote URL. */
export function githubRepoFromRemote(url: string): string | null {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?|[^@/\s]+@)github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export interface FeedbackIssue {
  title: string;
  description: string;
  bug: boolean;
}

export async function createFeedbackIssue(
  conn: { token: string; repo: string },
  issue: FeedbackIssue,
  fetchImpl: FetchLike = fetch as FetchLike,
): Promise<{ url: string; number: number }> {
  let res: Response;
  try {
    res = await fetchImpl(`https://api.github.com/repos/${conn.repo}/issues`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${conn.token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'aiworkplace',
      },
      body: JSON.stringify({ title: issue.title, body: feedbackBody(issue.description), labels: feedbackLabels(issue.bug) }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new FeedbackError(`Could not reach GitHub: ${e instanceof Error ? e.message : String(e)}`, 'network');
  }
  if (res.status === 401 || res.status === 403) {
    throw new FeedbackError('GitHub rejected the token, check it in Settings', 'token_rejected');
  }
  if (!res.ok) throw new FeedbackError(`GitHub returned HTTP ${res.status}`, 'github');
  try {
    const body = (await res.json()) as { html_url?: unknown; number?: unknown };
    if (typeof body.html_url !== 'string' || typeof body.number !== 'number') throw new Error('unexpected shape');
    return { url: body.html_url, number: body.number };
  } catch {
    throw new FeedbackError('GitHub returned an unexpected response', 'github');
  }
}
