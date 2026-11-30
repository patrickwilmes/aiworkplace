/**
 * Read-only Jira REST client. There is exactly one HTTP call site (`get`), it hardcodes
 * GET, and a test asserts that no other verb appears in this file.
 */

export interface JiraTicket {
  key: string;
  summary: string;
  status: string;
}

export interface JiraClient {
  search(jql: string): Promise<JiraTicket[]>;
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

type FetchLike = (url: string, init: { method: 'GET'; headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export function normalizeHost(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function ticketUrl(host: string, key: string): string {
  return `https://${normalizeHost(host)}/browse/${encodeURIComponent(key)}`;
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

  const toTicket = (i: Issue): JiraTicket => ({
    key: i.key,
    summary: i.fields?.summary ?? '(no summary)',
    status: i.fields?.status?.name ?? 'Unknown',
  });
  const fields = 'fields=summary,status&maxResults=100';
  const MAX_PAGES = 5;

  return {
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
