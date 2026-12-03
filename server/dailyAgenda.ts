import { and, asc, eq, gte, or, sql } from 'drizzle-orm';
import { AGENDA_WINDOW_MS } from '../shared/dailyAgenda.ts';
import type { AgendaStatus, GenerateAgendaResult, StoredAgenda } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { dailyAgenda, workItemChanges, workItems } from './db/schema.ts';

export class AgendaError extends Error {
  constructor(readonly code: string, message: string, readonly status = 502) {
    super(message);
  }
}

export const getAgenda = (ctx: AppContext): StoredAgenda | null => {
  const r = ctx.db.db.select().from(dailyAgenda).where(eq(dailyAgenda.id, 1)).get();
  return r ? { text: r.text, generatedAt: r.generatedAt, windowStart: r.windowStart, model: r.model } : null;
};

interface Changed { item: typeof workItems.$inferSelect; lastChange: number }

/** Work Items (Archived included) with a change log entry or an update time inside the window, newest change first. */
function changedItems(ctx: AppContext, windowStart: number): Changed[] {
  const { db } = ctx.db;
  const rows = db.select().from(workItems)
    .where(or(
      gte(workItems.updatedAt, windowStart),
      sql`exists (select 1 from ${workItemChanges} where ${workItemChanges.workItemId} = ${workItems.id} and ${workItemChanges.at} >= ${windowStart})`,
    )).all();
  return rows.map((item) => {
    const last = db.select({ m: sql<number | null>`max(${workItemChanges.at})` }).from(workItemChanges)
      .where(and(eq(workItemChanges.workItemId, item.id), gte(workItemChanges.at, windowStart))).get()?.m ?? 0;
    return { item, lastChange: Math.max(last, item.updatedAt >= windowStart ? item.updatedAt : 0) };
  }).sort((a, b) => b.lastChange - a.lastChange);
}

const describeChange = (c: typeof workItemChanges.$inferSelect): string =>
  c.kind === 'status' ? `moved to ${c.toStatus}` : c.kind.replace(/_/g, ' ');

function prompt(ctx: AppContext, { item }: Changed, windowStart: number): string {
  const entries = ctx.db.db.select().from(workItemChanges)
    .where(and(eq(workItemChanges.workItemId, item.id), gte(workItemChanges.at, windowStart)))
    .orderBy(asc(workItemChanges.at)).all();
  return [
    'Write short bullet points in the first person and past tense, for a daily stand-up, saying what I did on this work item. Use only the facts below, do not invent anything. Output only the bullets, each starting with "- ".',
    `Work item: ${item.key} ${item.title}`,
    `Changes:\n${entries.map((c) => `- ${describeChange(c)}`).join('\n') || `- the work item was updated (currently ${item.status})`}`,
  ].join('\n\n');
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
export function startAgenda(ctx: AppContext, requestedModel?: string, now = Date.now()): GenerateAgendaResult {
  if (agendaStatus(ctx).running) throw new AgendaError('already_running', 'A Daily Agenda is already being generated.', 409);
  const windowStart = now - AGENDA_WINDOW_MS;
  const changed = changedItems(ctx, windowStart);
  if (changed.length === 0) return { state: 'nothing_changed' };
  const model = requestedModel ?? ctx.config.load().ollamaModel;
  const status: AgendaStatus = { running: true, completed: 0, total: changed.length, error: null };
  runs.set(ctx, status);
  void runGeneration(ctx, changed, windowStart, model, status)
    .catch((e) => { status.error = e instanceof Error ? e.message : 'Generation failed.'; })
    .finally(() => { status.running = false; });
  return { state: 'started', total: changed.length };
}
