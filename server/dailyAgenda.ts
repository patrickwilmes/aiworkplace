import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { AGENDA_WINDOW_MS } from '../shared/dailyAgenda.ts';
import type { AgendaStatus, GenerateAgendaResult, StoredAgenda } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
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

interface Changed { item: typeof workItems.$inferSelect; lastChange: number; commits: Input }

const NO_COMMITS: Input = { messages: [], files: [], truncated: false };

/** The user's own non-merge commits inside the window on each linked branch, trimmed like Sprint descriptions. */
async function windowCommits(ctx: AppContext, workItemId: number, windowStart: number, now: number): Promise<{ input: Input; latest: number }> {
  const rows = ctx.db.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(links.id).all();
  const logs: string[] = [];
  let latest = 0;
  for (const l of rows) {
    if (!l.branch) continue;
    const email = (await ctx.runner.run('git', ['config', 'user.email'], { cwd: l.repoPath, timeoutMs: 10_000 }).catch(() => null))?.stdout.trim();
    if (!email) continue;
    const bounds = [`--after=@${Math.floor(windowStart / 1000)}`, `--before=@${Math.ceil(now / 1000)}`];
    const r = await ctx.runner.run('git', ['log', '-p', '--no-merges', '--fixed-strings', `--author=<${email}>`, `--format=${COMMIT_MARK}%s%n%ct`, ...bounds, `refs/heads/${l.branch}`, '--'], { cwd: l.repoPath, timeoutMs: 30_000 }).catch(() => null);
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

/** Work Items (Archived included) with a change log entry, an update time or an own commit inside the window, newest change first. */
async function changedItems(ctx: AppContext, windowStart: number, now: number): Promise<Changed[]> {
  const { db } = ctx.db;
  const out: Changed[] = [];
  for (const item of db.select().from(workItems).all()) {
    const last = db.select({ m: sql<number | null>`max(${workItemChanges.at})` }).from(workItemChanges)
      .where(and(eq(workItemChanges.workItemId, item.id), gte(workItemChanges.at, windowStart))).get()?.m ?? 0;
    const { input, latest } = await windowCommits(ctx, item.id, windowStart, now);
    const lastChange = Math.max(last, item.updatedAt >= windowStart ? item.updatedAt : 0, latest);
    if (lastChange === 0) continue;
    out.push({ item, lastChange, commits: input.messages.length ? input : NO_COMMITS });
  }
  return out.sort((a, b) => b.lastChange - a.lastChange);
}

const describeChange = (c: typeof workItemChanges.$inferSelect): string =>
  c.kind === 'status' ? `moved to ${c.toStatus}` : c.kind.replace(/_/g, ' ');

function prompt(ctx: AppContext, { item, commits }: Changed, windowStart: number): string {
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
  ].filter(Boolean).join('\n\n');
}

const runs = new WeakMap<AppContext, AgendaStatus>();

export const agendaStatus = (ctx: AppContext): AgendaStatus =>
  runs.get(ctx) ?? { running: false, completed: 0, total: 0, error: null };

async function runGeneration(ctx: AppContext, changed: Changed[], windowStart: number, model: string, status: AgendaStatus): Promise<void> {
  const { ollamaHost } = ctx.config.load();
  const sections: string[] = [];
  for (const c of changed) {
    let bullets: string;
    try {
      bullets = (await ctx.ollama.generate({ host: ollamaHost, model, prompt: prompt(ctx, c, windowStart) })).trim();
    } catch (e) {
      throw new AgendaError('ollama_unavailable', `The local model is not available: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
    if (c.commits.truncated) bullets = `${bullets}\n\n_${TRUNCATION_NOTE}_`;
    sections.push(`## ${c.item.key} ${c.item.title}\n\n${bullets}`);
    status.completed += 1;
  }
  const agenda: StoredAgenda = { text: sections.join('\n\n'), generatedAt: Date.now(), windowStart, model };
  ctx.db.db.insert(dailyAgenda).values({ id: 1, ...agenda })
    .onConflictDoUpdate({ target: dailyAgenda.id, set: agenda }).run();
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
    .finally(() => { status.running = false; });
  return { state: 'started', total: changed.length };
}
