/**
 * Create-only Jira REST client (ADR 0004). Reads use `get`; the single write is `createIssue`
 * (POST). A test asserts that no PUT, PATCH or DELETE appears in this file.
 */

export interface JiraTicket {
  key: string;
  summary: string;
  status: string;
}

export interface NewIssue {
  title: string;
  description: string;
  project: string;
  issueType: string;
  /** Raw JSON values, sent exactly as typed. */
  defaults: Array<{ fieldId: string; value: string }>;
}

export interface JiraClient {
  search(jql: string): Promise<JiraTicket[]>;
  createIssue(issue: NewIssue): Promise<{ key: string }>;
}

export class JiraError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'network' | 'http' | 'config') {
    super(message);
    this.name = 'JiraError';
  }
}

export interface JiraConnection {
  host: string;
  email: string;
  token: string;
}

type FetchLike = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export function normalizeHost(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function ticketUrl(host: string, key: string): string {
  return `https://${normalizeHost(host)}/browse/${encodeURIComponent(key)}`;
}

function adf(text: string): unknown {
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim() !== '');
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
  };
}

/** Jira's own error text: `errorMessages` plus per-field `errors`, joined. */
async function jiraErrorMessage(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { errorMessages?: string[]; errors?: Record<string, string> };
    const parts = [...(body.errorMessages ?? []), ...Object.entries(body.errors ?? {}).map(([k, v]) => `${k}: ${v}`)];
    return parts.length ? parts.join('; ') : undefined;
  } catch {
    return undefined;
  }
}

interface Issue { key: string; fields?: { summary?: string; status?: { name?: string } } }

export function createJiraClient(conn: JiraConnection, fetchImpl: FetchLike = fetch as FetchLike): JiraClient {
  const host = normalizeHost(conn.host);
  if (!host) throw new JiraError('Set the Jira host in Settings', 'config');
  const cloud = conn.email.trim() !== '';
  const auth = cloud
    ? `Basic ${Buffer.from(`${conn.email.trim()}:${conn.token}`).toString('base64')}`
    : `Bearer ${conn.token}`;

  async function get(pathAndQuery: string): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchImpl(`https://${host}${pathAndQuery}`, {
        method: 'GET',
        headers: { authorization: auth, accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new JiraError(`Could not reach ${host}: ${e instanceof Error ? e.message : String(e)}`, 'network');
    }
    if (res.status === 401 || res.status === 403) {
      throw new JiraError(
        `Jira rejected the credentials (HTTP ${res.status}). Check the API token${cloud ? ' and email' : ''} in Settings.`,
        'auth',
      );
    }
    if (!res.ok) throw new JiraError(`Jira returned HTTP ${res.status}`, 'http');
    try {
      return await res.json();
    } catch {
      throw new JiraError('Jira returned a response that is not JSON (is the host correct?)', 'http');
    }
  }

  async function createIssue(issue: NewIssue): Promise<{ key: string }> {
    const fields: Record<string, unknown> = {
      project: { key: issue.project },
      issuetype: { name: issue.issueType },
      summary: issue.title,
      description: cloud ? adf(issue.description) : issue.description,
    };
    for (const d of issue.defaults) fields[d.fieldId] = JSON.parse(d.value);
    let res: Response;
    try {
      res = await fetchImpl(`https://${host}/rest/api/${cloud ? 3 : 2}/issue`, {
        method: 'POST',
        headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ fields }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new JiraError(`Could not reach ${host}: ${e instanceof Error ? e.message : String(e)}`, 'network');
    }
    if (!res.ok) {
      const detail = await jiraErrorMessage(res);
      if (res.status === 401) throw new JiraError(`Jira rejected the credentials (HTTP 401). Check the API token${cloud ? ' and email' : ''} in Settings.`, 'auth');
      throw new JiraError(detail ?? `Jira returned HTTP ${res.status}`, res.status === 403 ? 'auth' : 'http');
    }
    try {
      const body = (await res.json()) as { key?: string };
      if (!body.key) throw new Error('no key');
      return { key: body.key };
    } catch {
      throw new JiraError('Jira created the issue but returned no key', 'http');
    }
  }

  const toTicket = (i: Issue): JiraTicket => ({
    key: i.key,
    summary: i.fields?.summary ?? '(no summary)',
    status: i.fields?.status?.name ?? 'Unknown',
  });
  const fields = 'fields=summary,status&maxResults=100';
  const MAX_PAGES = 5;

  return {
    createIssue,
    async search(jql) {
      const out: JiraTicket[] = [];
      const q = `jql=${encodeURIComponent(jql)}`;
      if (cloud) {
        // Jira Cloud: token-paginated /search/jql.
        let token: string | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const body = (await get(`/rest/api/3/search/jql?${q}&${fields}${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`)) as
            { issues?: Issue[]; nextPageToken?: string };
          out.push(...(body.issues ?? []).map(toTicket));
          token = body.nextPageToken;
          if (!token) break;
        }
      } else {
        // Self-hosted Jira (Server/Data Center): offset pagination.
        for (let page = 0; page < MAX_PAGES; page++) {
          const body = (await get(`/rest/api/2/search?${q}&${fields}&startAt=${out.length}`)) as { issues?: Issue[]; total?: number };
          const issues = body.issues ?? [];
          out.push(...issues.map(toTicket));
          if (!issues.length || out.length >= (body.total ?? 0)) break;
        }
      }
      return out;
    },
  };
}
