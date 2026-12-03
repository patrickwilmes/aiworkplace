import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  CreateWorkItemBody, HealthResponse, JiraTokenBody, Settings, SettingsResponse, SetupResponse,
  UpdateWorkItemBody, InboxMergeRequestRef, CreateFromMergeRequestBody, ChecklistTemplateBody, TickBody, WORK_ITEM_STATUSES, type WorkItemStatus, DecideCheckoutBody, ManageRepoBody, InboxResponse, LinkTicketBody, CreateTodoBody, UpdateTodoBody, ReorderTodosBody, CreateReferenceBody, CreateJiraTicketBody,
} from '../shared/schemas.ts';
import { ConfigStore, defaultConfigPath } from './config.ts';
import { createGhAdapter, createGlabAdapter, type ForgeAdapter } from './forge.ts';
import { createKeychainStore, FEEDBACK_TOKEN, JIRA_TOKEN, type SecretStore } from './secrets.ts';
import { applyTemplate, checklistSections, pruneTicks, recordSkips, resetForBackwardMove, setTick } from './checklists.ts';
import { addReference, deleteReference, listReferences } from './references.ts';
import { addTodo, deleteTodo, listTodos, reorderTodos, updateTodo } from './todos.ts';
import {
  clearDecision, compose, promotedPaths, setDecision, setManaged, unmanage,
} from './repos.ts';
import { ProjectsRootError, Scanner } from './scanner.ts';
import { links } from './db/schema.ts';
import { discoverMergeRequests, dismissMergeRequest, findJiraKey, forgetMergeRequest, type DiscoveryResult } from './discovery.ts';
import { dismissTicket, getTicket, listInbox, storeSync } from './inbox.ts';
import { createJiraClient, JiraError, type JiraClient, type JiraConnection } from './jira.ts';
import { MrViewService } from './mrService.ts';
import { createOllamaClient, type OllamaClient } from './ollama.ts';
import { PullTracker } from './ollamaPull.ts';
import { workItemDetail } from './workItemDetail.ts';
import { BaseRefResolver, StatusCache, StatusWatcher } from './worktreeStatus.ts';
import { computeDerived } from './derived.ts';
import { computeAttention } from './attention.ts';
import { blockedBody, decideTransition, needsAcknowledgementBody } from './transitions.ts';
import { registerArchiveRoutes } from './routes/archive.ts';
import { clearDeferred, settleQueueOf, specifyingBlock } from './queues.ts';
import { registerQueueRoutes } from './routes/queues.ts';
import { registerDailyAgendaRoutes } from './routes/dailyAgenda.ts';
import { registerSprintRoutes } from './routes/sprints.ts';
import { activeSprint } from './sprints.ts';
import { registerChangesRoutes } from './routes/changes.ts';
import { registerWorktreeRoutes } from './routes/worktrees.ts';
import { checkSetup } from './setup.ts';
import {
  createWorkItem, deleteWorkItem, DuplicateKeyError, getWorkItem, listWorkItems, updateWorkItem,
} from './workItems.ts';
import { openDb, schemaVersion, type Db } from './db/index.ts';
import { createRunner, type Runner } from './exec.ts';
import type { FetchLike } from './feedback.ts';
import { registerFeedbackRoutes } from './routes/feedback.ts';
import { registerOriginGuard } from './security.ts';
import { EventHub, registerSse } from './sse.ts';

export interface AppOptions {
  port: number;
  dbPath: string;
  webDir?: string;
  runner?: Runner;
  scanTtlMs?: number;
  watchIntervalMs?: number;
  /** Where Archive writes its files. Defaults to ~/.aiworkplace/archive. */
  archiveRoot?: string;
  /** Test seam: builds the Jira client. Defaults to the real read-only REST client. */
  jiraClient?: (conn: JiraConnection) => JiraClient;
  configPath?: string;
  secrets?: SecretStore;
  glab?: ForgeAdapter;
  gh?: ForgeAdapter;
  /** Test seam: the local Ollama client. */
  ollama?: OllamaClient;
  logger?: boolean;
  /** Test seam: the HTTP client used to file Feedback on GitHub. */
  feedbackFetch?: FetchLike;
  /** This app's own checkout; its `origin` remote is where Feedback is filed. */
  appRoot?: string;
}

export interface AppContext {
  db: Db;
  runner: Runner;
  hub: EventHub;
  config: ConfigStore;
  secrets: SecretStore;
  glab: ForgeAdapter;
  gh: ForgeAdapter;
  scanner: Scanner;
  jiraClient: (conn: JiraConnection) => JiraClient;
  jiraLastSync: { ok: boolean; message: string; at: number } | null;
  feedbackFetch?: FetchLike;
  appRoot: string;
  statusCache: StatusCache;
  baseRefs: BaseRefResolver;
  watcher: StatusWatcher;
  archiveRoot: string;
  mrViews: MrViewService;
  ollama: OllamaClient;
  pulls: PullTracker;
  /** Last live Merge Request discovery; held in memory only (ADR 0003). */
  discovered: DiscoveryResult | null;
}

export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false });
  const runner = opts.runner ?? createRunner();
  const ctx: AppContext = {
    db: openDb(opts.dbPath),
    runner,
    hub: new EventHub(),
    config: new ConfigStore(opts.configPath ?? defaultConfigPath()),
    secrets: opts.secrets ?? createKeychainStore(runner),
    glab: opts.glab ?? createGlabAdapter(runner),
    gh: opts.gh ?? createGhAdapter(runner),
    ollama: opts.ollama ?? createOllamaClient(),
    scanner: new Scanner(runner, opts.scanTtlMs),
    jiraClient: opts.jiraClient ?? ((c) => createJiraClient(c)),
    jiraLastSync: null,
    discovered: null,
    feedbackFetch: opts.feedbackFetch,
    appRoot: opts.appRoot ?? path.resolve(import.meta.dirname, '..'),
  } as AppContext;
  ctx.pulls = new PullTracker(ctx.ollama, (r) => ctx.hub.publish({ type: 'ollama-pull-finished', data: r }));
  ctx.archiveRoot = opts.archiveRoot ?? path.join(os.homedir(), '.aiworkplace', 'archive');
  ctx.statusCache = new StatusCache(runner);
  ctx.baseRefs = new BaseRefResolver(runner);
  ctx.watcher = new StatusWatcher(ctx.db, ctx.statusCache, ctx.baseRefs, (paths) => ctx.hub.publish({ type: 'worktree-status', data: { paths } }), opts.watchIntervalMs);
  ctx.mrViews = new MrViewService(ctx);
  ctx.hub.onSize = (n) => ctx.watcher.setClients(n);
  app.decorate('ctx', ctx);
  app.addHook('onClose', async () => {
    ctx.watcher.stop();
    ctx.db.sqlite.close();
  });

  registerOriginGuard(app, opts.port);

  // Archived Work Items are read-only: every mutation that belongs to one is refused in one place.
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const p = req.url.split('?')[0]!;
    let workItemId: number | undefined;
    let m: RegExpExecArray | null;
    if (/^\/api\/work-items\/(\d+)\/archive$/.test(p)) return; // the archive action itself
    if ((m = /^\/api\/work-items\/(\d+)(?:\/(?:todos(?:\/order)?|worktrees|links|jira-ticket))?$/.exec(p))) workItemId = Number(m[1]);
    else if ((m = /^\/api\/todos\/(\d+)$/.exec(p))) {
      workItemId = (ctx.db.sqlite.prepare('select work_item_id w from todos where id = ?').get(Number(m[1])) as { w: number } | undefined)?.w;
    } else if ((m = /^\/api\/links\/(\d+)(?:\/(?!open$).*)?$/.exec(p))) {
      workItemId = (ctx.db.sqlite.prepare('select work_item_id w from links where id = ?').get(Number(m[1])) as { w: number } | undefined)?.w;
    }
    if (workItemId === undefined) return;
    const row = ctx.db.sqlite.prepare('select status from work_items where id = ?').get(workItemId) as { status: string } | undefined;
    if (row?.status === 'Archived') {
      return reply.code(409).send({ error: 'archived', message: 'This Work Item is archived and read-only.' });
    }
  });

  app.get('/api/health', async () =>
    HealthResponse.parse({
      status: 'ok',
      version: '0.1.0',
      time: new Date().toISOString(),
      db: { schemaVersion: schemaVersion(ctx.db.sqlite) },
    }),
  );
  registerSse(app, ctx.hub);

  // ---- Settings & Setup (ticket 002) ----
  const settingsResponse = async () =>
    SettingsResponse.parse({ ...ctx.config.load(), jiraTokenSet: await ctx.secrets.has(JIRA_TOKEN), feedbackTokenSet: await ctx.secrets.has(FEEDBACK_TOKEN) });

  app.get('/api/settings', settingsResponse);
  app.get('/api/ollama/models', async (req, reply) => {
    const q = (req.query as { host?: unknown }).host;
    const host = (typeof q === 'string' && q.trim()) || ctx.config.load().ollamaHost;
    try {
      return { models: [...(await ctx.ollama.listModels(host))].sort((a, b) => a.localeCompare(b)) };
    } catch (e) {
      return reply.code(502).send({ error: 'ollama_unavailable', message: e instanceof Error ? e.message : 'Ollama is unreachable' });
    }
  });
  app.get('/api/ollama/pull', async () => ctx.pulls.status());
  app.post('/api/ollama/pull', async (req, reply) => {
    const body = (req.body ?? {}) as { host?: unknown; model?: unknown };
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!model) return reply.code(400).send({ error: 'invalid_model', message: 'Enter a model name to install.' });
    const host = (typeof body.host === 'string' && body.host.trim()) || ctx.config.load().ollamaHost;
    if (!ctx.pulls.start(host, model)) return reply.code(409).send({ error: 'pull_running', message: 'A model is already being installed.' });
    return reply.code(202).send(ctx.pulls.status());
  });
  app.put('/api/settings', async (req, reply) => {
    const parsed = Settings.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_settings', message: z.prettifyError(parsed.error) });
    if (!parsed.data.awaitingDeployEnabled) {
      const stuck = listWorkItems(ctx.db).filter((i) => i.status === 'Awaiting Deploy');
      if (stuck.length) {
        return reply.code(409).send({
          error: 'awaiting_deploy_occupied',
          message: `Cannot turn off Awaiting Deploy while Work Items are in it: ${stuck.map((i) => i.key).join(', ')}. Move them first.`,
          workItems: stuck.map((i) => ({ id: i.id, key: i.key, title: i.title })),
        });
      }
    }
    if (!parsed.data.sprintReviewEnabled && activeSprint(ctx.db)) {
      return reply.code(409).send({
        error: 'sprint_active',
        message: 'Cannot switch off Sprint Review while a Sprint is active. End the Sprint first.',
      });
    }
    ctx.config.save({ ...parsed.data, checklists: ctx.config.load().checklists });
    ctx.hub.publish({ type: 'settings' });
    return settingsResponse();
  });
  app.put('/api/settings/checklists/:status', async (req, reply) => {
    const status = (req.params as { status: string }).status;
    if (!WORK_ITEM_STATUSES.some((s) => s === status) || status === 'Archived') {
      return reply.code(404).send({ error: 'unknown_status', message: 'No checklist for this Status' });
    }
    const parsed = ChecklistTemplateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_checklist', message: z.prettifyError(parsed.error) });
    const current = ctx.config.load();
    const checklists = applyTemplate(current.checklists, status, parsed.data);
    ctx.config.save({ ...current, checklists });
    pruneTicks(ctx.db, checklists);
    ctx.hub.publish({ type: 'settings' });
    ctx.hub.publish({ type: 'work-items' });
    return settingsResponse();
  });
  app.put('/api/settings/jira-token', async (req, reply) => {
    const parsed = JiraTokenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_token', message: 'A token is required' });
    try {
      await ctx.secrets.set(JIRA_TOKEN, parsed.data.token);
    } catch (e) {
      return reply.code(500).send({ error: 'keychain_error', message: e instanceof Error ? e.message : 'Keychain error' });
    }
    return settingsResponse(); // never echoes the token
  });
  app.delete('/api/settings/jira-token', async () => {
    await ctx.secrets.delete(JIRA_TOKEN);
    return settingsResponse();
  });
  registerFeedbackRoutes(app, ctx, settingsResponse);
  app.get('/api/setup', async () =>
    SetupResponse.parse(
      await checkSetup(ctx, ctx.config.load(), await ctx.secrets.has(JIRA_TOKEN), ctx.jiraLastSync),
    ),
  );

  // ---- Scanner (ticket 003) ----
  const scanNow = (force = false) =>
    ctx.scanner.scan(ctx.config.load(), force, promotedPaths(ctx.db));
  const scanResult = async (force = false) => compose(ctx.db, await scanNow(force));
  const scanFailure = (e: unknown, reply: { code(n: number): { send(b: unknown): unknown } }) => {
    if (e instanceof ProjectsRootError) return reply.code(400).send({ error: 'projects_root_unreadable', message: e.message });
    throw e;
  };
  const pathQuery = (req: { query: unknown }) => String((req.query as { path?: string }).path ?? '');

  app.get('/api/repositories', async (req, reply) => {
    const refresh = (req.query as { refresh?: string }).refresh;
    try {
      return await scanResult(refresh === '1' || refresh === 'true');
    } catch (e) {
      return scanFailure(e, reply);
    }
  });

  // ---- Managed Repositories & Ambiguous Checkouts (ticket 004) ----
  app.put('/api/managed-repos', async (req, reply) => {
    const parsed = ManageRepoBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_managed_repo', message: z.prettifyError(parsed.error) });
    try {
      const scan = await scanNow();
      if (!scan.repositories.some((r) => r.path === parsed.data.path)) {
        return reply.code(404).send({ error: 'not_a_repository', message: 'That path is not a known Repository. Rescan or resolve it first.' });
      }
      setManaged(ctx.db, parsed.data);
      ctx.hub.publish({ type: 'repositories' });
      return compose(ctx.db, scan);
    } catch (e) {
      return scanFailure(e, reply);
    }
  });
  app.delete('/api/managed-repos', async (req, reply) => {
    if (!unmanage(ctx.db, pathQuery(req))) return reply.code(404).send({ error: 'not_found', message: 'Repository is not managed' });
    ctx.hub.publish({ type: 'repositories' });
    try {
      return await scanResult();
    } catch (e) {
      return scanFailure(e, reply);
    }
  });
  app.put('/api/checkout-decisions', async (req, reply) => {
    const parsed = DecideCheckoutBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_decision', message: z.prettifyError(parsed.error) });
    const { path: p, decision } = parsed.data;
    const worktreeOf = parsed.data.worktreeOf ?? null;
    try {
      const scan = await scanNow();
      const item = scan.ambiguous.find((a) => a.path === p);
      if (!item) return reply.code(404).send({ error: 'not_ambiguous', message: 'That path is not a currently flagged Ambiguous Checkout.' });
      if (!item.options.includes(decision)) {
        return reply.code(400).send({ error: 'decision_not_allowed', message: `"${decision}" is not a valid resolution for this kind of checkout (${item.kind}).` });
      }
      if (decision === 'worktree') {
        if (!worktreeOf) return reply.code(400).send({ error: 'invalid_decision', message: 'Say which Repository this is a Worktree of.' });
        if (!scan.repositories.some((r) => r.path === worktreeOf)) {
          return reply.code(400).send({ error: 'unknown_repository', message: 'The chosen Repository is not a known Repository.' });
        }
      } else if (worktreeOf) {
        return reply.code(400).send({ error: 'invalid_decision', message: 'worktreeOf only applies to the "worktree" resolution.' });
      }
      setDecision(ctx.db, p, decision, decision === 'worktree' ? worktreeOf : null);
      ctx.hub.publish({ type: 'repositories' });
      return await scanResult(); // promoting to Repository changes the scan key, so this rescans
    } catch (e) {
      return scanFailure(e, reply);
    }
  });
  app.delete('/api/checkout-decisions', async (req, reply) => {
    if (!clearDecision(ctx.db, pathQuery(req))) return reply.code(404).send({ error: 'not_found', message: 'No decision recorded for that path' });
    ctx.hub.publish({ type: 'repositories' });
    try {
      return await scanResult();
    } catch (e) {
      return scanFailure(e, reply);
    }
  });

  // ---- Jira Inbox (ticket 015). Read-only: see server/jira.ts ----
  const inboxResponse = () => InboxResponse.parse({
    tickets: listInbox(ctx.db),
    mergeRequests: ctx.discovered?.mergeRequests ?? [],
    mergeRequestsError: ctx.discovered?.error ?? null,
    lastSync: ctx.jiraLastSync,
  });
  const keyOf = (req: { params: unknown }) => (req.params as { key: string }).key;
  const ticketNotFound = { error: 'not_found', message: 'Ticket not found in the Inbox cache' };

  app.get('/api/inbox', async () => inboxResponse());
  const refreshMergeRequests = async () => {
    ctx.discovered = await discoverMergeRequests(ctx);
    ctx.hub.publish({ type: 'inbox' });
  };
  app.post('/api/inbox/merge-requests/refresh', async () => {
    await refreshMergeRequests();
    return inboxResponse();
  });
  const mrNotFound = { error: 'not_found', message: 'Merge Request is not in the Inbox. Refresh and try again.' };
  const findInboxMr = (ref: { repoPath: string; forge: string; number: number }) =>
    ctx.discovered?.mergeRequests.find((m) => m.repoPath === ref.repoPath && m.forge === ref.forge && m.number === ref.number);
  app.post('/api/inbox/merge-requests/dismiss', async (req, reply) => {
    const parsed = InboxMergeRequestRef.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_merge_request', message: z.prettifyError(parsed.error) });
    if (!findInboxMr(parsed.data)) return reply.code(404).send(mrNotFound);
    dismissMergeRequest(ctx, parsed.data.repoPath, parsed.data.forge, parsed.data.number);
    ctx.hub.publish({ type: 'inbox' });
    return inboxResponse();
  });
  app.post('/api/inbox/merge-requests/create-work-item', async (req, reply) => {
    const body = CreateFromMergeRequestBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_merge_request', message: z.prettifyError(body.error) });
    const mr = findInboxMr(body.data);
    if (!mr) return reply.code(404).send(mrNotFound);
    const parsed = CreateWorkItemBody.safeParse({
      key: `${mr.repoName}-mr-${mr.number}`.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, ''),
      title: mr.title.slice(0, 300),
      status: body.data.status,
      jiraKey: findJiraKey(ctx, mr),
    });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_work_item', message: z.prettifyError(parsed.error) });
    if (parsed.data.status === 'Inbox') {
      return reply.code(400).send({ error: 'invalid_status', message: 'A Work Item cannot be created in Inbox' });
    }
    const disabled = disabledStatus(parsed.data.status);
    if (disabled) return reply.code(400).send(disabled);
    try {
      const item = createWorkItem(ctx.db, parsed.data);
      ctx.db.db.insert(links).values({
        workItemId: item.id, repoPath: mr.repoPath, branch: mr.sourceBranch, worktreePath: null,
        mrRef: JSON.stringify({ forge: mr.forge, number: mr.number, url: mr.url }), createdAt: Date.now(),
      }).run();
      forgetMergeRequest(ctx, mr.repoPath, mr.forge, mr.number);
      ctx.hub.publish({ type: 'work-items' });
      ctx.hub.publish({ type: 'inbox' });
      return reply.code(201).send(item);
    } catch (e) {
      if (e instanceof DuplicateKeyError) return reply.code(409).send({ error: 'duplicate_key', message: e.message });
      throw e;
    }
  });
  app.post('/api/inbox/sync', async (_req, reply) => {
    await refreshMergeRequests();
    const settings = ctx.config.load();
    const token = await ctx.secrets.get(JIRA_TOKEN);
    if (!settings.jiraHost.trim() || !token) {
      return reply.code(400).send({ error: 'jira_not_configured', message: 'Set the Jira host and API token in Settings first' });
    }
    try {
      const tickets = await ctx.jiraClient({ host: settings.jiraHost, email: settings.jiraEmail, token }).search(settings.jiraJql);
      storeSync(ctx.db, settings.jiraHost, tickets);
      ctx.jiraLastSync = { ok: true, message: `Fetched ${tickets.length} ticket${tickets.length === 1 ? '' : 's'}`, at: Date.now() };
      ctx.hub.publish({ type: 'inbox' });
      return inboxResponse();
    } catch (e) {
      const message = e instanceof JiraError ? e.message : `Jira sync failed: ${e instanceof Error ? e.message : String(e)}`;
      ctx.jiraLastSync = { ok: false, message, at: Date.now() };
      return reply.code(502).send({ error: 'jira_error', message });
    }
  });
  app.post('/api/inbox/:key/dismiss', async (req, reply) => {
    if (!dismissTicket(ctx.db, keyOf(req))) return reply.code(404).send(ticketNotFound);
    ctx.hub.publish({ type: 'inbox' });
    return inboxResponse();
  });
  app.post('/api/inbox/:key/create-work-item', async (req, reply) => {
    const t = getTicket(ctx.db, keyOf(req));
    if (!t) return reply.code(404).send(ticketNotFound);
    const parsed = CreateWorkItemBody.safeParse({ key: t.key, title: t.summary.slice(0, 300), status: 'Specifying', jiraKey: t.key });
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_work_item', message: z.prettifyError(parsed.error) });
    try {
      const item = createWorkItem(ctx.db, parsed.data);
      ctx.hub.publish({ type: 'work-items' });
      return reply.code(201).send(item);
    } catch (e) {
      if (e instanceof DuplicateKeyError) {
        return reply.code(409).send({ error: 'duplicate_key', message: `${e.message}. Link the ticket to it instead.` });
      }
      throw e;
    }
  });
  app.post('/api/inbox/:key/link', async (req, reply) => {
    const t = getTicket(ctx.db, keyOf(req));
    if (!t) return reply.code(404).send(ticketNotFound);
    const parsed = LinkTicketBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_link', message: 'workItemId is required' });
    const item = updateWorkItem(ctx.db, parsed.data.workItemId, { jiraKey: t.key });
    if (!item) return reply.code(404).send(notFound);
    ctx.hub.publish({ type: 'work-items' });
    return item;
  });

  // ---- Work Items (ticket 005) ----
  const idOf = (req: { params: unknown }) => {
    const n = Number((req.params as { id: string }).id);
    return Number.isInteger(n) ? n : NaN;
  };
  const notFound = { error: 'not_found', message: 'Work Item not found' };

  const disabledStatus = (status: string | undefined) =>
    status === 'Awaiting Deploy' && !ctx.config.load().awaitingDeployEnabled
      ? { error: 'status_disabled', message: 'Awaiting Deploy is turned off in Settings' }
      : null;

  app.get('/api/work-items', async () => listWorkItems(ctx.db));
  app.get('/api/work-items/progress', async () => {
    const settings = ctx.config.load();
    return listWorkItems(ctx.db).map((i) => ({
      workItemId: i.id,
      status: i.status,
      segments: checklistSections(ctx.db, i.id, i.status, settings).map((s) => ({
        status: s.status,
        state: s.state,
        total: s.items.length,
        ticked: s.items.filter((it) => it.ticked).length,
        skippedOpen: s.skipped ? s.items.filter((it) => !it.ticked).length : 0,
      })),
    }));
  });
  app.get('/api/work-items/:id', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    return item ?? reply.code(404).send(notFound);
  });
  app.post('/api/work-items', async (req, reply) => {
    const parsed = CreateWorkItemBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_work_item', message: z.prettifyError(parsed.error) });
    const disabled = disabledStatus(parsed.data.status);
    if (disabled) return reply.code(400).send(disabled);
    const move = decideTransition(ctx.db, null, 'Inbox', parsed.data.status, ctx.config.load(), parsed.data.acknowledgedSkips);
    if (move.outcome === 'blocked') return reply.code(409).send(blockedBody(move));
    if (move.outcome === 'needs_acknowledgement') return reply.code(409).send(needsAcknowledgementBody(move));
    try {
      const item = createWorkItem(ctx.db, parsed.data);
      recordSkips(ctx.db, item.id, move.skipped);
      ctx.hub.publish({ type: 'work-items' });
      return reply.code(201).send(item);
    } catch (e) {
      if (e instanceof DuplicateKeyError) return reply.code(409).send({ error: 'duplicate_key', message: e.message });
      throw e;
    }
  });
  app.patch('/api/work-items/:id', async (req, reply) => {
    const parsed = UpdateWorkItemBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_work_item', message: z.prettifyError(parsed.error) });
    const disabled = disabledStatus(parsed.data.status);
    if (disabled) return reply.code(400).send(disabled);
    const before = getWorkItem(ctx.db, idOf(req));
    if (!before) return reply.code(404).send(notFound);
    let skipped: WorkItemStatus[] = [];
    if (parsed.data.status === 'Specifying' && before.status !== 'Specifying') {
      const reason = specifyingBlock(ctx.db, before.id);
      if (reason) return reply.code(409).send({ error: 'queue_order', message: reason });
    }
    if (parsed.data.status !== undefined) {
      const move = decideTransition(ctx.db, before.id, before.status, parsed.data.status, ctx.config.load(), parsed.data.acknowledgedSkips ?? []);
      if (move.outcome === 'blocked') return reply.code(409).send(blockedBody(move));
      if (move.outcome === 'needs_acknowledgement') return reply.code(409).send(needsAcknowledgementBody(move));
      skipped = move.skipped;
    }
    const item = updateWorkItem(ctx.db, idOf(req), parsed.data);
    if (!item) return reply.code(404).send(notFound);
    if (parsed.data.status !== undefined) resetForBackwardMove(ctx.db, item.id, before.status, parsed.data.status, ctx.config.load());
    recordSkips(ctx.db, item.id, skipped);
    if (parsed.data.status === 'Specifying') clearDeferred(ctx.db, item.id);
    settleQueueOf(ctx.db, item.id);
    ctx.hub.publish({ type: 'work-items' });
    return item;
  });
  app.post('/api/work-items/:id/jira-ticket', async (req, reply) => {
    const parsed = CreateJiraTicketBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_ticket', message: z.prettifyError(parsed.error) });
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    if (item.jiraKey) return reply.code(409).send({ error: 'ticket_exists', message: `This Work Item already has Ticket ${item.jiraKey}` });
    const settings = ctx.config.load();
    const token = await ctx.secrets.get(JIRA_TOKEN);
    if (!settings.jiraHost.trim() || !token) {
      return reply.code(400).send({ error: 'jira_not_configured', message: 'Set the Jira host and API token in Settings first' });
    }
    if (!settings.jiraProject.trim() || !settings.jiraIssueType.trim()) {
      return reply.code(400).send({ error: 'ticket_defaults_missing', message: 'Set the Jira project and issue type in Settings first' });
    }
    try {
      const { key } = await ctx.jiraClient({ host: settings.jiraHost, email: settings.jiraEmail, token }).createIssue({
        title: parsed.data.title,
        description: parsed.data.description,
        project: settings.jiraProject,
        issueType: settings.jiraIssueType,
        defaults: settings.jiraTicketDefaults.map((d) => ({ fieldId: d.fieldId, value: d.value })),
      });
      const updated = updateWorkItem(ctx.db, item.id, { jiraKey: key });
      ctx.hub.publish({ type: 'work-items' });
      return reply.code(201).send(updated);
    } catch (e) {
      const message = e instanceof JiraError ? e.message : `Creating the Jira Ticket failed: ${e instanceof Error ? e.message : String(e)}`;
      return reply.code(502).send({ error: 'jira_error', message });
    }
  });
  app.get('/api/work-items/:id/checklists', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    return item ? checklistSections(ctx.db, item.id, item.status, ctx.config.load()) : reply.code(404).send(notFound);
  });
  app.put('/api/work-items/:id/checklist-items/:itemId', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const parsed = TickBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_tick', message: z.prettifyError(parsed.error) });
    const itemId = (req.params as { itemId: string }).itemId;
    const result = setTick(ctx.db, item.id, item.status, ctx.config.load(), itemId, parsed.data.ticked);
    if (result === 'not_found') return reply.code(404).send({ error: 'not_found', message: 'Checklist Item not found' });
    if (result === 'locked') return reply.code(409).send({ error: 'checklist_locked', message: 'This Status has not been reached yet' });
    ctx.hub.publish({ type: 'work-items' });
    return checklistSections(ctx.db, item.id, item.status, ctx.config.load());
  });
  // ---- Notes, to-dos, spec file (ticket 006) ----
  const todoId = (req: { params: unknown }) => Number((req.params as { todoId: string }).todoId);
  const badTodo = (reply: { code(n: number): { send(b: unknown): unknown } }, e: z.ZodError) =>
    reply.code(400).send({ error: 'invalid_todo', message: z.prettifyError(e) });

  app.get('/api/work-items/:id/todos', async (req, reply) =>
    getWorkItem(ctx.db, idOf(req)) ? listTodos(ctx.db, idOf(req)) : reply.code(404).send(notFound),
  );
  app.post('/api/work-items/:id/todos', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    const parsed = CreateTodoBody.safeParse(req.body);
    if (!parsed.success) return badTodo(reply, parsed.error);
    const todo = addTodo(ctx.db, idOf(req), parsed.data.text);
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(todo);
  });
  app.put('/api/work-items/:id/todos/order', async (req, reply) => {
    const parsed = ReorderTodosBody.safeParse(req.body);
    if (!parsed.success) return badTodo(reply, parsed.error);
    const list = reorderTodos(ctx.db, idOf(req), parsed.data.ids);
    if (!list) return reply.code(400).send({ error: 'invalid_order', message: 'ids must list every to-do exactly once' });
    ctx.hub.publish({ type: 'work-items' });
    return list;
  });
  app.patch('/api/todos/:todoId', async (req, reply) => {
    const parsed = UpdateTodoBody.safeParse(req.body);
    if (!parsed.success) return badTodo(reply, parsed.error);
    const todo = updateTodo(ctx.db, todoId(req), parsed.data);
    if (!todo) return reply.code(404).send({ error: 'not_found', message: 'To-do not found' });
    ctx.hub.publish({ type: 'work-items' });
    return todo;
  });
  app.delete('/api/todos/:todoId', async (req, reply) => {
    if (!deleteTodo(ctx.db, todoId(req))) return reply.code(404).send({ error: 'not_found', message: 'To-do not found' });
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });
  app.get('/api/work-items/:id/references', async (req, reply) =>
    getWorkItem(ctx.db, idOf(req)) ? listReferences(ctx.db, idOf(req)) : reply.code(404).send(notFound),
  );
  app.post('/api/work-items/:id/references', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    const parsed = CreateReferenceBody.safeParse(req.body);
    if (!parsed.success) {
      const field = String(parsed.error.issues[0]?.path[0] ?? 'body');
      return reply.code(400).send({ error: 'invalid_reference', field, message: z.prettifyError(parsed.error) });
    }
    const ref = addReference(ctx.db, idOf(req), parsed.data);
    if (!ref) return reply.code(409).send({ error: 'duplicate_reference', field: 'url', message: 'This URL is already a Reference on this Work Item' });
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(ref);
  });
  app.delete('/api/references/:referenceId', async (req, reply) => {
    const id = Number((req.params as { referenceId: string }).referenceId);
    if (!deleteReference(ctx.db, id)) return reply.code(404).send({ error: 'not_found', message: 'Reference not found' });
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });
  app.get('/api/work-items/:id/detail', async (req, reply) =>
    getWorkItem(ctx.db, idOf(req)) ? workItemDetail(ctx, idOf(req)) : reply.code(404).send(notFound),
  );
  app.post('/api/work-items/:id/open-spec', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const spec = item.specPath;
    if (!spec) return reply.code(400).send({ error: 'no_spec', message: 'This Work Item has no spec path' });
    // Absolute paths only: a relative value could be read as an option by `code`.
    if (!spec.startsWith('/') || !fs.existsSync(spec)) {
      return reply.code(400).send({ error: 'spec_missing', message: `Spec file not found: ${spec}` });
    }
    try {
      const r = await ctx.runner.run('code', ['--', spec], { timeoutMs: 10_000 });
      if (r.exitCode !== 0) return reply.code(502).send({ error: 'open_failed', message: r.stderr || 'code exited with an error' });
    } catch {
      return reply.code(503).send({ error: 'code_missing', message: '`code` is not installed; see Setup' });
    }
    return reply.code(204).send();
  });

  registerWorktreeRoutes(app, ctx);
  registerChangesRoutes(app, ctx);
  registerArchiveRoutes(app, ctx);
  registerQueueRoutes(app, ctx);
  registerSprintRoutes(app, ctx);
  registerDailyAgendaRoutes(app, ctx);
  app.get('/api/attention', async () => computeAttention(ctx));
  // Suggestions only: nothing here ever changes a Work Item's status.
  app.get('/api/work-items/:id/derived', async (req, reply) => {
    const item = getWorkItem(ctx.db, Number((req.params as { id: string }).id));
    return item ? computeDerived(ctx, item) : reply.code(404).send({ error: 'not_found', message: 'Work Item not found' });
  });

  app.delete('/api/work-items/:id', async (req, reply) => {
    if (!deleteWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });

  if (opts.webDir && fs.existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
      return reply.sendFile('index.html', path.resolve(opts.webDir!));
    });
  }
  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
}
