import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { AGENDA_WINDOW_MS } from '../shared/dailyAgenda.ts';
import type { AgendaStatus, FinishedAgenda, GenerateAgendaResult, StoredAgenda } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { OllamaUnreachableError } from './ollama.ts';
import type { MergeRequestActivity } from './forge.ts';
import { parseMrRef } from './worktrees.ts';
import { COMMIT_MARK, TRUNCATION_NOTE, trimLog, type Input } from './descriptions.ts';
import { dailyAgenda, links, workItemChanges, workItems } from './db/schema.ts';

export class AgendaError extends Error {
  constructor(readonly code: string, message: string, readonly status = 502) {
    super(message);
  }
}

export const getAgenda = (ctx: AppContext): StoredAgenda | null => {
  const r = ctx.db.db.select().from(dailyAgenda).where(eq(dailyAgenda.id, 1)).get();
  return r ? { text: r.text, generatedAt: r.generatedAt, windowStart: r.windowStart, model: r.model } : null;
};

interface MrInfo { activity: MergeRequestActivity[]; unavailable: boolean }
interface Changed { item: typeof workItems.$inferSelect; lastChange: number; commits: Input; mr: MrInfo }

const MR_UNAVAILABLE = 'Merge Request information unavailable';

/** Live Merge Request activity in the window for every linked Merge Request. Nothing is stored (ADR 0003); a Forge failure only flags the item. */
async function windowMrActivity(ctx: AppContext, workItemId: number, windowStart: number): Promise<MrInfo> {
  const out: MrInfo = { activity: [], unavailable: false };
  const rows = ctx.db.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(links.id).all();
  for (const l of rows) {
    const mr = parseMrRef(l.mrRef);
    if (!mr) continue;
    const adapter = mr.forge === 'gitlab' ? ctx.glab : ctx.gh;
    try {
      const a = await adapter.readMergeRequestActivity(l.repoPath, mr.number, windowStart);
      if (a.lastAt > 0) out.activity.push(a);
    } catch {
      out.unavailable = true;
    }
  }
  return out;
}

const describeMr = (a: MergeRequestActivity): string => {
  const events = [a.opened && 'opened', a.merged && 'merged', a.closed && 'closed'].filter(Boolean).join(', ');
  const comments = a.comments.map((c) => `  - review comment ${c.own ? 'I posted' : `received from ${c.author}`}: ${c.body.replace(/\s+/g, ' ').slice(0, 300)}`);
  return [`- ${a.title}${events ? ` (${events} in the window)` : ''}`, ...comments].join('\n');
};

const NO_COMMITS: Input = { messages: [], files: [], truncated: false };

/** The linked branch's ref: the local branch, else its remote-tracking branch, else null when both are gone. */
async function branchRef(ctx: AppContext, repoPath: string, branch: string): Promise<string | null> {
  for (const pattern of [`refs/heads/${branch}`, `refs/remotes/*/${branch}`]) {
    const r = await ctx.runner.run('git', ['for-each-ref', '--format=%(refname)', pattern], { cwd: repoPath, timeoutMs: 10_000 }).catch(() => null);
    const ref = r?.exitCode === 0 ? r.stdout.split('\n').find((x) => x.trim() && !x.endsWith('/HEAD')) : undefined;
    if (ref) return ref.trim();
  }
  return null;
}

/** The user's own non-merge commits inside the window on each linked branch, trimmed like Sprint descriptions. */
async function windowCommits(ctx: AppContext, workItemId: number, windowStart: number, now: number): Promise<{ input: Input; latest: number }> {
  const rows = ctx.db.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(links.id).all();
  const logs: string[] = [];
  let latest = 0;
  for (const l of rows) {
    if (!l.branch) continue;
    const ref = await branchRef(ctx, l.repoPath, l.branch);
    if (!ref) continue;
    const email = (await ctx.runner.run('git', ['config', 'user.email'], { cwd: l.repoPath, timeoutMs: 10_000 }).catch(() => null))?.stdout.trim();
    if (!email) continue;
    const bounds = [`--after=@${Math.floor(windowStart / 1000)}`, `--before=@${Math.ceil(now / 1000)}`];
    const r = await ctx.runner.run('git', ['log', '-p', '--no-merges', '--fixed-strings', `--author=<${email}>`, `--format=${COMMIT_MARK}%s%n%ct`, ...bounds, ref, '--'], { cwd: l.repoPath, timeoutMs: 30_000 }).catch(() => null);
    if (r && r.exitCode === 0 && r.stdout.trim()) {
      const lines = r.stdout.split('\n');
      const kept: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        kept.push(lines[i]!);
        if (lines[i]!.startsWith(COMMIT_MARK)) {
          latest = Math.max(latest, Number(lines[i + 1]) * 1000 || 0);
          i++;
        }
      }
      logs.push(kept.join('\n'));
    }
  }
  const inputs = logs.map((l) => trimLog(l));
  return {
    input: { messages: inputs.flatMap((i) => i.messages), files: inputs.flatMap((i) => i.files), truncated: inputs.some((i) => i.truncated) },
    latest,
  };
}

/** A Work Item's last change and commits inside the window, or null when nothing happened to it. */
async function changedItem(ctx: AppContext, item: typeof workItems.$inferSelect, windowStart: number, now: number): Promise<Changed | null> {
  const last = ctx.db.db.select({ m: sql<number | null>`max(${workItemChanges.at})` }).from(workItemChanges)
    .where(and(eq(workItemChanges.workItemId, item.id), gte(workItemChanges.at, windowStart))).get()?.m ?? 0;
  const { input, latest } = await windowCommits(ctx, item.id, windowStart, now);
  const mr = await windowMrActivity(ctx, item.id, windowStart);
  const lastChange = Math.max(last, item.updatedAt >= windowStart ? item.updatedAt : 0, latest, ...mr.activity.map((a) => a.lastAt));
  if (lastChange === 0) return null;
  return { item, lastChange, commits: input.messages.length ? input : NO_COMMITS, mr };
}

/** Work Items (Archived included) with a change log entry, an update time or an own commit inside the window, newest change first. */
async function changedItems(ctx: AppContext, windowStart: number, now: number): Promise<Changed[]> {
  const out: Changed[] = [];
  for (const item of ctx.db.db.select().from(workItems).all()) {
    const c = await changedItem(ctx, item, windowStart, now);
    if (c) out.push(c);
  }
  return out.sort((a, b) => b.lastChange - a.lastChange);
}

const describeChange = (c: typeof workItemChanges.$inferSelect): string =>
  c.kind === 'status' ? `moved to ${c.toStatus}` : c.kind.replace(/_/g, ' ');

function prompt(ctx: AppContext, { item, commits, mr }: Changed, windowStart: number): string {
  const entries = ctx.db.db.select().from(workItemChanges)
    .where(and(eq(workItemChanges.workItemId, item.id), gte(workItemChanges.at, windowStart)))
    .orderBy(asc(workItemChanges.at)).all();
  return [
    'Write short bullet points in the first person and past tense, for a daily stand-up, saying what I did on this work item. Use only the facts below, do not invent anything. Output only the bullets, each starting with "- ".',
    `Work item: ${item.key} ${item.title}`,
    `Changes:\n${entries.map((c) => `- ${describeChange(c)}`).join('\n') || `- the work item was updated (currently ${item.status})`}`,
    commits.messages.length ? `Commits:\n${commits.messages.map((m) => `- ${m}`).join('\n')}` : '',
    commits.files.length ? `Code changes:\n${commits.files.join('\n')}` : '',
    commits.truncated ? 'Note: the code changes were truncated.' : '',
    mr.activity.length ? `Merge Requests:\n${mr.activity.map(describeMr).join('\n')}` : '',
    mr.unavailable ? `Note: ${MR_UNAVAILABLE}.` : '',
  ].filter(Boolean).join('\n\n');
}

const runs = new WeakMap<AppContext, AgendaStatus>();
const lastFinished = new WeakMap<AppContext, FinishedAgenda>();

export const agendaStatus = (ctx: AppContext): AgendaStatus => ({
  ...(runs.get(ctx) ?? { running: false, completed: 0, total: 0, error: null }),
  finished: lastFinished.get(ctx) ?? null,
});

const NOT_GENERATED = '_Not generated: ';

/** Keys of Work Items whose section carries the "not generated" marker. */
export const notGeneratedKeys = (text: string): string[] =>
  [...text.matchAll(/^## (\S+) .*\n\n_Not generated: /gm)].map((m) => m[1]!);

/** One Work Item's section. A failed model call yields a "not generated" section with the raw facts; an unreachable Ollama throws. */
async function renderSection(ctx: AppContext, c: Changed, windowStart: number, model: string): Promise<{ section: string; failure: string | null }> {
  const { ollamaHost } = ctx.config.load();
  const heading = `## ${c.item.key} ${c.item.title}`;
  try {
    let bullets = (await ctx.ollama.generate({ host: ollamaHost, model, prompt: prompt(ctx, c, windowStart) })).trim();
    if (c.commits.truncated) bullets = `${bullets}\n\n_${TRUNCATION_NOTE}_`;
    if (c.mr.unavailable) bullets = `${bullets}\n\n_${MR_UNAVAILABLE}_`;
    return { section: `${heading}\n\n${bullets}`, failure: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : 'unknown error';
    if (e instanceof OllamaUnreachableError) throw new AgendaError('ollama_unavailable', `The local model is not available: ${message}`);
    const entries = ctx.db.db.select().from(workItemChanges)
      .where(and(eq(workItemChanges.workItemId, c.item.id), gte(workItemChanges.at, windowStart)))
      .orderBy(asc(workItemChanges.at)).all();
    const facts = [
      ...entries.map((x) => `- ${describeChange(x)}`),
      ...c.commits.messages.map((m) => `- commit: ${m}`),
      ...c.mr.activity.map(describeMr),
      ...(c.mr.unavailable ? [`_${MR_UNAVAILABLE}_`] : []),
    ];
    const reason = message.replace(/\s+/g, ' ');
    return { section: `${heading}\n\n${NOT_GENERATED}${reason}_${facts.length ? `\n\n${facts.join('\n')}` : ''}`, failure: reason };
  }
}

async function runGeneration(ctx: AppContext, changed: Changed[], windowStart: number, model: string, status: AgendaStatus): Promise<void> {
  const sections: string[] = [];
  for (const c of changed) {
    sections.push((await renderSection(ctx, c, windowStart, model)).section);
    status.completed += 1;
  }
  const agenda: StoredAgenda = { text: sections.join('\n\n'), generatedAt: Date.now(), windowStart, model };
  ctx.db.db.insert(dailyAgenda).values({ id: 1, ...agenda })
    .onConflictDoUpdate({ target: dailyAgenda.id, set: agenda }).run();
}

/** Regenerates one "not generated" Work Item with the stored window and model and replaces only its section. */
export async function retryAgendaItem(ctx: AppContext, key: string, now = Date.now()): Promise<void> {
  if (agendaStatus(ctx).running) throw new AgendaError('already_running', 'A Daily Agenda is already being generated.', 409);
  const stored = getAgenda(ctx);
  if (!stored || !notGeneratedKeys(stored.text).includes(key)) throw new AgendaError('not_retryable', 'That Work Item has no failed section to retry.', 404);
  const item = ctx.db.db.select().from(workItems).where(eq(workItems.key, key)).get();
  const changed = item ? await changedItem(ctx, item, stored.windowStart, now) : null;
  if (!changed) throw new AgendaError('not_retryable', 'That Work Item has nothing to regenerate.', 404);
  const { section, failure } = await renderSection(ctx, changed, stored.windowStart, stored.model);
  if (failure) throw new AgendaError('generation_failed', failure);
  const parts = stored.text.split(/^(?=## )/m).map((p) => p.trimEnd());
  const text = parts.map((p) => (p.startsWith(`## ${key} `) ? section : p)).join('\n\n');
  ctx.db.db.update(dailyAgenda).set({ text }).where(eq(dailyAgenda.id, 1)).run();
}

/**
 * Starts generation in the background and returns at once. One run at a time. A failed run keeps the previous
 * Agenda and records its reason in the status.
 */
export async function startAgenda(ctx: AppContext, requestedModel?: string, now = Date.now()): Promise<GenerateAgendaResult> {
  if (agendaStatus(ctx).running) throw new AgendaError('already_running', 'A Daily Agenda is already being generated.', 409);
  const windowStart = now - AGENDA_WINDOW_MS;
  const changed = await changedItems(ctx, windowStart, now);
  if (changed.length === 0) return { state: 'nothing_changed' };
  const model = requestedModel ?? ctx.config.load().ollamaModel;
  const status: AgendaStatus = { running: true, completed: 0, total: changed.length, error: null };
  runs.set(ctx, status);
  void runGeneration(ctx, changed, windowStart, model, status)
    .catch((e) => { status.error = e instanceof Error ? e.message : 'Generation failed.'; })
    .finally(() => {
      status.running = false;
      const finished: FinishedAgenda = { id: randomUUID(), ok: status.error === null, ...(status.error !== null && { error: status.error }) };
      lastFinished.set(ctx, finished);
      ctx.hub.publish({ type: 'daily-agenda-finished', data: finished });
    });
  return { state: 'started', total: changed.length };
}
