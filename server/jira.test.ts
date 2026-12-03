import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createJiraClient, JiraError, normalizeHost, type JiraClient, type JiraTicket } from './jira.ts';
import { HOST, testApp } from './testutil.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function fakeFetch(pages: Array<{ status?: number; body?: unknown; text?: string } | Error>) {
  const calls: Call[] = [];
  let i = 0;
  const fn = async (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const p = pages[Math.min(i++, pages.length - 1)]!;
    if (p instanceof Error) throw p;
    return new Response(p.text ?? JSON.stringify(p.body ?? {}), { status: p.status ?? 200 });
  };
  return { fn, calls };
}
const issue = (key: string, summary = `S ${key}`, status = 'To Do') => ({ key, fields: { summary, status: { name: status } } });

describe('create-only guarantee', () => {
  it('source contains no PUT, PATCH or DELETE and a single POST call site', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, 'jira.ts'), 'utf8');
    expect(src).not.toMatch(/['"`](PUT|PATCH|DELETE)['"`]/i);
    expect(src.match(/method: 'POST'/g)).toHaveLength(1);
    expect(src.match(/method: 'GET',/g)).toHaveLength(1);
  });

  it('only issues GET requests, including when paginating', async () => {
    const f = fakeFetch([{ body: { issues: [issue('A-1')], nextPageToken: 't2' } }, { body: { issues: [issue('A-2')] } }]);
    await createJiraClient({ host: 'x.atlassian.net', email: 'me@x.com', token: 'tok' }, f.fn).search('project = A');
    expect(f.calls.length).toBe(2);
    expect(f.calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

describe('createIssue', () => {
  const base = { title: 'T', description: 'D', project: 'PRJ', issueType: 'Task' };
  it('sends title, description, project, issue type and every default as typed', async () => {
    const f = fakeFetch([{ status: 201, body: { key: 'PRJ-9' } }]);
    const out = await createJiraClient({ host: 'jira.corp.example', email: '', token: 'pat' }, f.fn).createIssue({
      ...base,
      defaults: [{ fieldId: 'customfield_1', value: '{"id":"10001"}' }, { fieldId: 'customfield_2', value: '42' }],
    });
    expect(out).toEqual({ key: 'PRJ-9' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.method).toBe('POST');
    expect(f.calls[0]!.url).toBe('https://jira.corp.example/rest/api/2/issue');
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({
      fields: { project: { key: 'PRJ' }, issuetype: { name: 'Task' }, summary: 'T', description: 'D', customfield_1: { id: '10001' }, customfield_2: 42 },
    });
  });

  it('Jira Cloud uses API v3 with an ADF description', async () => {
    const f = fakeFetch([{ status: 201, body: { key: 'PRJ-1' } }]);
    await createJiraClient({ host: 'x.atlassian.net', email: 'me@x.com', token: 't' }, f.fn).createIssue({ ...base, defaults: [] });
    expect(f.calls[0]!.url).toBe('https://x.atlassian.net/rest/api/3/issue');
    expect(JSON.parse(f.calls[0]!.body!).fields.description).toMatchObject({ type: 'doc', version: 1 });
  });

  it("surfaces Jira's own error message", async () => {
    const f = fakeFetch([{ status: 400, body: { errorMessages: ['Bad request'], errors: { customfield_1: 'Field is required' } } }]);
    await expect(
      createJiraClient({ host: 'h.example', email: '', token: 't' }, f.fn).createIssue({ ...base, defaults: [] }),
    ).rejects.toMatchObject({ kind: 'http', message: 'Bad request; customfield_1: Field is required' });
  });
});

describe('jira client', () => {
  it('Jira Cloud: basic auth, search/jql, follows nextPageToken', async () => {
    const f = fakeFetch([{ body: { issues: [issue('A-1', 'One', 'In Progress')], nextPageToken: 'p2' } }, { body: { issues: [issue('A-2')] } }]);
    const out = await createJiraClient({ host: 'https://x.atlassian.net/', email: 'me@x.com', token: 'tok' }, f.fn).search('assignee = currentUser()');
    expect(out.map((t) => t.key)).toEqual(['A-1', 'A-2']);
    expect(out[0]).toEqual({ key: 'A-1', summary: 'One', status: 'In Progress' });
    expect(f.calls[0]!.url).toMatch(/^https:\/\/x\.atlassian\.net\/rest\/api\/3\/search\/jql\?jql=assignee%20%3D%20currentUser\(\)/);
    expect(f.calls[1]!.url).toContain('nextPageToken=p2');
    expect(f.calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('me@x.com:tok').toString('base64')}`);
  });

  it('self-hosted: bearer auth, v2 search, startAt pagination until total', async () => {
    const f = fakeFetch([{ body: { issues: [issue('B-1'), issue('B-2')], total: 3 } }, { body: { issues: [issue('B-3')], total: 3 } }]);
    const out = await createJiraClient({ host: 'jira.corp.example', email: '', token: 'pat' }, f.fn).search('x');
    expect(out.map((t) => t.key)).toEqual(['B-1', 'B-2', 'B-3']);
    expect(f.calls[0]!.url).toContain('/rest/api/2/search?');
    expect(f.calls[1]!.url).toContain('startAt=2');
    expect(f.calls[0]!.headers.authorization).toBe('Bearer pat');
  });

  it('classifies auth, http, network and non-JSON failures', async () => {
    const conn = { host: 'h.example', email: '', token: 't' };
    const run = (p: Parameters<typeof fakeFetch>[0][number]) => createJiraClient(conn, fakeFetch([p]).fn).search('x');
    await expect(run({ status: 401 })).rejects.toMatchObject({ kind: 'auth', message: expect.stringContaining('401') });
    await expect(run({ status: 403 })).rejects.toMatchObject({ kind: 'auth' });
    await expect(run({ status: 500 })).rejects.toMatchObject({ kind: 'http' });
    await expect(run(new Error('ENOTFOUND'))).rejects.toMatchObject({ kind: 'network' });
    await expect(run({ text: '<html>login</html>' })).rejects.toMatchObject({ kind: 'http' });
  });

  it('never puts the token in an error message', async () => {
    const e = await createJiraClient({ host: 'h', email: '', token: 'SECRET-TOKEN' }, fakeFetch([{ status: 401 }]).fn).search('x').catch((x) => x);
    expect(e).toBeInstanceOf(JiraError);
    expect(e.message).not.toContain('SECRET-TOKEN');
  });

  it('normalizes hosts and rejects an empty one', () => {
    expect(normalizeHost(' https://a.b/ ')).toBe('a.b');
    expect(() => createJiraClient({ host: ' ', email: '', token: 't' })).toThrow(JiraError);
  });
});

describe('inbox API', () => {
  let close: (() => Promise<unknown>) | undefined;
  afterEach(async () => close?.());

  async function boot(initial: JiraTicket[] | Error = []) {
    const state = { result: initial as JiraTicket[] | Error, conns: [] as unknown[] };
    const jiraClient = (conn: unknown): JiraClient => {
      state.conns.push(conn);
      return { search: async () => { if (state.result instanceof Error) throw state.result; return state.result; }, createIssue: async () => ({ key: 'X-1' }) };
    };
    const t = await testApp({ jiraClient });
    close = () => t.app.close();
    const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
      t.app.inject({ method, url, headers: HOST, payload });
    const configure = async () => {
      const s = (await call('GET', '/api/settings')).json();
      await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, jiraHost: 'jira.example.com', jiraEmail: 'me@example.com' });
      await call('PUT', '/api/settings/jira-token', { token: 'tok' });
    };
    return { call, state, configure };
  }
  const T = (key: string, status = 'To Do'): JiraTicket => ({ key, summary: `Summary of ${key}`, status });

  it('refuses to sync until host and token are set', async () => {
    const { call } = await boot();
    const res = await call('POST', '/api/inbox/sync');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('jira_not_configured');
  });

  it('syncs with the configured JQL/credentials and lists tickets with browse URLs', async () => {
    const { call, state, configure } = await boot([T('P-1'), T('P-2')]);
    await configure();
    const res = (await call('POST', '/api/inbox/sync')).json();
    expect(res.tickets.map((t: { key: string }) => t.key)).toEqual(['P-1', 'P-2']);
    expect(res.tickets[0].url).toBe('https://jira.example.com/browse/P-1');
    expect(state.conns[0]).toMatchObject({ host: 'jira.example.com', email: 'me@example.com', token: 'tok' });
    expect((await call('GET', '/api/inbox')).json().tickets).toHaveLength(2);
  });

  it('creating a Work Item moves the ticket out of the Inbox and shows its Jira status', async () => {
    const { call, state, configure } = await boot([T('P-1', 'In Review'), T('P-2')]);
    await configure();
    await call('POST', '/api/inbox/sync');
    const created = await call('POST', '/api/inbox/P-1/create-work-item');
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ key: 'P-1', jiraKey: 'P-1', title: 'Summary of P-1', jiraStatus: 'In Review', status: 'Specifying' });
    expect((await call('GET', '/api/inbox')).json().tickets.map((t: { key: string }) => t.key)).toEqual(['P-2']);
    // Status is informational and follows the next sync; the Work Item status is untouched.
    state.result = [T('P-1', 'Done'), T('P-2')];
    await call('POST', '/api/inbox/sync');
    const item = (await call('GET', `/api/work-items/${created.json().id}`)).json();
    expect(item).toMatchObject({ jiraStatus: 'Done', status: 'Specifying' });
  });

  it('create-work-item reports a key clash with a pointer to linking', async () => {
    const { call, configure } = await boot([T('P-1')]);
    await configure();
    await call('POST', '/api/work-items', { key: 'P-1', title: 'local' });
    await call('POST', '/api/inbox/sync');
    const res = await call('POST', '/api/inbox/P-1/create-work-item');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/Link the ticket/);
  });

  it('links a ticket to an existing Work Item', async () => {
    const { call, configure } = await boot([T('P-3', 'Blocked')]);
    await configure();
    const wi = (await call('POST', '/api/work-items', { key: 'local-1', title: 'mine' })).json();
    await call('POST', '/api/inbox/sync');
    const res = await call('POST', '/api/inbox/P-3/link', { workItemId: wi.id });
    expect(res.json()).toMatchObject({ jiraKey: 'P-3', jiraStatus: 'Blocked' });
    expect((await call('GET', '/api/inbox')).json().tickets).toEqual([]);
    expect((await call('POST', '/api/inbox/P-3/link', { workItemId: 999 })).statusCode).toBe(404);
    expect((await call('POST', '/api/inbox/NOPE-1/link', { workItemId: wi.id })).statusCode).toBe(404);
  });

  it('dismissals persist across syncs; tickets no longer returned leave the Inbox', async () => {
    const { call, state, configure } = await boot([T('P-1'), T('P-2')]);
    await configure();
    await call('POST', '/api/inbox/sync');
    expect((await call('POST', '/api/inbox/P-1/dismiss')).json().tickets.map((t: { key: string }) => t.key)).toEqual(['P-2']);
    await call('POST', '/api/inbox/sync');
    expect((await call('GET', '/api/inbox')).json().tickets.map((t: { key: string }) => t.key)).toEqual(['P-2']);
    state.result = [T('P-1')]; // P-2 resolved in Jira
    await call('POST', '/api/inbox/sync');
    expect((await call('GET', '/api/inbox')).json().tickets).toEqual([]);
    expect((await call('POST', '/api/inbox/GONE-1/dismiss')).statusCode).toBe(404);
  });

  it('surfaces auth failures in Setup and keeps the previous Inbox', async () => {
    const { call, state, configure } = await boot([T('P-1')]);
    await configure();
    await call('POST', '/api/inbox/sync');
    expect((await call('GET', '/api/setup')).json().jira.lastSync).toMatchObject({ ok: true });

    state.result = new JiraError('Jira rejected the credentials (HTTP 401). Check the API token and email in Settings.', 'auth');
    const res = await call('POST', '/api/inbox/sync');
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toMatch(/rejected the credentials/);
    expect((await call('GET', '/api/setup')).json().jira.lastSync).toMatchObject({ ok: false, message: expect.stringMatching(/401/) });
    expect((await call('GET', '/api/inbox')).json().tickets).toHaveLength(1);
    expect((await call('GET', '/api/inbox')).json().lastSync.ok).toBe(false);
  });

  it('wraps unexpected errors without leaking the token', async () => {
    const { call, state, configure } = await boot(new Error('boom'));
    await configure();
    const res = await call('POST', '/api/inbox/sync');
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('"tok"');
    void state;
  });
});

describe('Ticket Defaults in Settings', () => {
  it('stores project, issue type and defaults; rejects invalid JSON', async () => {
    const t = await testApp();
    try {
      const call = (payload: Record<string, unknown>) => t.app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload });
      const s = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
      const defaults = [{ label: 'Sprint', fieldId: 'customfield_10020', value: '123' }];
      const ok = await call({ ...s, jiraProject: 'PRJ', jiraIssueType: 'Task', jiraTicketDefaults: defaults });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ jiraProject: 'PRJ', jiraIssueType: 'Task', jiraTicketDefaults: defaults });
      const bad = await call({ ...s, jiraTicketDefaults: [{ label: 'Sprint', fieldId: 'customfield_10020', value: '{nope' }] });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().message).toMatch(/valid JSON/);
      expect((await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json().jiraTicketDefaults).toEqual(defaults);
    } finally {
      await t.app.close();
    }
  });
});

describe('create Jira Ticket on a Work Item', () => {
  async function boot(create: JiraClient['createIssue'], configure = true) {
    const issues: Array<Parameters<JiraClient['createIssue']>[0]> = [];
    const jiraClient = (): JiraClient => ({
      search: async () => [],
      createIssue: async (i) => { issues.push(i); return create(i); },
    });
    const t = await testApp({ jiraClient });
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => t.app.inject({ method, url, headers: HOST, payload });
    if (configure) {
      const s = (await call('GET', '/api/settings')).json();
      await call('PUT', '/api/settings', {
        ...s, jiraTokenSet: undefined, jiraHost: 'jira.example.com', jiraEmail: 'me@example.com',
        jiraProject: 'PRJ', jiraIssueType: 'Task', jiraTicketDefaults: [{ label: 'Sprint', fieldId: 'customfield_1', value: '7' }],
      });
      await call('PUT', '/api/settings/jira-token', { token: 'tok' });
    }
    const item = (await call('POST', '/api/work-items', { key: 'w-1', title: 'Work' })).json();
    return { t, call, issues, item };
  }

  it('creates the Ticket with defaults, stores jiraKey and keeps key', async () => {
    const { t, call, issues, item } = await boot(async () => ({ key: 'PRJ-5' }));
    try {
      const res = await call('POST', `/api/work-items/${item.id}/jira-ticket`, { title: 'Edited', description: 'Details' });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ key: 'w-1', jiraKey: 'PRJ-5' });
      expect(issues).toEqual([{ title: 'Edited', description: 'Details', project: 'PRJ', issueType: 'Task', defaults: [{ fieldId: 'customfield_1', value: '7' }] }]);
      const again = await call('POST', `/api/work-items/${item.id}/jira-ticket`, { title: 'Edited' });
      expect(again.statusCode).toBe(409);
      expect(issues).toHaveLength(1);
    } finally {
      await t.app.close();
    }
  });

  it('shows a Jira error and leaves the Work Item unchanged', async () => {
    const { t, call, item } = await boot(async () => { throw new JiraError('Field is required', 'http'); });
    try {
      const res = await call('POST', `/api/work-items/${item.id}/jira-ticket`, { title: 'T' });
      expect(res.statusCode).toBe(502);
      expect(res.json().message).toBe('Field is required');
      expect((await call('GET', `/api/work-items`)).json()[0].jiraKey).toBeNull();
    } finally {
      await t.app.close();
    }
  });

  it('refuses when Jira is not connected', async () => {
    const { t, call, item } = await boot(async () => ({ key: 'PRJ-1' }), false);
    try {
      const res = await call('POST', `/api/work-items/${item.id}/jira-ticket`, { title: 'T' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('jira_not_configured');
    } finally {
      await t.app.close();
    }
  });
});
