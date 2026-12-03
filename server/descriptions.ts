import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import type { GenerateDescriptionResult, SprintView, WorkItemDescription } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { links, workItemDescriptions, workItems } from './db/schema.ts';
import { explicitMemberIds } from './sprints.ts';
import { managedMap } from './repos.ts';

export const MAX_DIFF_CHARS = 24_000;
const MAX_SPEC_CHARS = 8_000;
export const COMMIT_MARK = '\u0001COMMIT ';
export const GENERATED_FILES = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock|Gemfile\.lock|dist\/|build\/|node_modules\/)|\.(lock|min\.js|min\.css|map|snap)$|\.generated\./;
export const TRUNCATION_NOTE = 'The input was truncated, so this description may be incomplete.';

export const getDescription = (ctx: AppContext, workItemId: number): WorkItemDescription => {
  const row = ctx.db.db.select().from(workItemDescriptions).where(eq(workItemDescriptions.workItemId, workItemId)).get();
  return row ? { state: 'generated', text: row.text, truncated: row.truncated, generatedAt: row.generatedAt } : { state: 'not_generated' };
};

export interface Input { messages: string[]; files: string[]; truncated: boolean }

/** Splits `git log -p` output into commit subjects and per-file patches, dropping generated files and cutting the biggest. */
export function trimLog(log: string, maxChars = MAX_DIFF_CHARS): Input {
  const messages: string[] = [];
  const sections: Array<{ path: string; text: string }> = [];
  let cur: { path: string; text: string } | null = null;
  for (const line of log.split('\n')) {
    if (line.startsWith(COMMIT_MARK)) { messages.push(line.slice(COMMIT_MARK.length)); cur = null; continue; }
    const m = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (m) { cur = { path: m[1]!, text: '' }; sections.push(cur); }
    if (cur) cur.text += line + '\n';
  }
  let truncated = false;
  let kept = sections.filter((s) => !GENERATED_FILES.test(s.path));
  if (kept.length < sections.length) truncated = true;
  let total = kept.reduce((n, s) => n + s.text.length, 0);
  while (total > maxChars && kept.length > 0) {
    const biggest = kept.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    kept = kept.filter((s) => s !== biggest);
    total -= biggest.text.length;
    truncated = true;
  }
  return { messages, files: kept.map((s) => s.text), truncated };
}

async function branchLog(ctx: AppContext, link: typeof links.$inferSelect, sprint: SprintView, explicit: boolean): Promise<string> {
  const fmt = `--format=${COMMIT_MARK}%s`;
  const branch = `refs/heads/${link.branch}`;
  const bounds = [`--after=@${Math.floor(sprint.startedAt / 1000)}`, `--before=@${Math.ceil((sprint.endedAt ?? Date.now()) / 1000)}`];
  let args: string[];
  if (explicit) {
    const base = await ctx.baseRefs.resolve(link.repoPath, managedMap(ctx.db).get(link.repoPath)?.baseBranch ?? null);
    args = base ? ['log', '-p', fmt, `${base}..${branch}`, '--'] : ['log', '-p', '-n', '20', fmt, branch, '--'];
  } else {
    args = ['log', '-p', fmt, ...bounds, branch, '--'];
  }
  const r = await ctx.runner.run('git', args, { cwd: link.repoPath, timeoutMs: 30_000 }).catch(() => null);
  return r && r.exitCode === 0 ? r.stdout : '';
}

function readSpec(specPath: string | null): string | null {
  if (!specPath || !specPath.startsWith('/')) return null;
  try { return fs.readFileSync(specPath, 'utf8').slice(0, MAX_SPEC_CHARS); } catch { return null; }
}

/** Builds the prompt from the code changes of every Link, combined, plus the spec when there is one. */
async function buildPrompt(ctx: AppContext, workItemId: number, sprint: SprintView): Promise<{ prompt: string; truncated: boolean }> {
  const item = ctx.db.db.select().from(workItems).where(eq(workItems.id, workItemId)).get()!;
  const explicit = explicitMemberIds(ctx.db, sprint.id).includes(workItemId);
  const rows = ctx.db.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(links.id).all();
  const logs = await Promise.all(rows.map((l) => branchLog(ctx, l, sprint, explicit)));
  const inputs = logs.map((l) => trimLog(l));
  const truncated = inputs.some((i) => i.truncated);
  const spec = readSpec(item.specPath);
  const parts = [
    'Write a short description (3-5 sentences) of what was done on this work item, for a sprint demo. Use plain language and do not invent details.',
    `Work item: ${item.key} ${item.title}`,
    spec ? `Spec:\n${spec}` : '',
    `Commits:\n${inputs.flatMap((i) => i.messages).map((m) => `- ${m}`).join('\n') || '(none)'}`,
    `Code changes:\n${inputs.flatMap((i) => i.files).join('\n') || '(none)'}`,
    truncated ? 'Note: the code changes were truncated.' : '',
  ];
  return { prompt: parts.filter(Boolean).join('\n\n'), truncated };
}

/** Generates and stores a description. A failing or unreachable model never throws and never overwrites an earlier text. */
export async function generateDescription(ctx: AppContext, workItemId: number, sprint: SprintView): Promise<GenerateDescriptionResult> {
  const { prompt, truncated } = await buildPrompt(ctx, workItemId, sprint);
  const { ollamaHost, ollamaModel } = ctx.config.load();
  let text: string;
  try {
    text = (await ctx.ollama.generate({ host: ollamaHost, model: ollamaModel, prompt })).trim();
    if (!text) throw new Error('Model returned an empty description');
  } catch {
    return { state: 'unavailable', message: 'The local model is not available right now. Try again later.' };
  }
  if (truncated) text = `${text}\n\n${TRUNCATION_NOTE}`;
  const generatedAt = Date.now();
  ctx.db.db.insert(workItemDescriptions).values({ workItemId, text, truncated, generatedAt })
    .onConflictDoUpdate({ target: workItemDescriptions.workItemId, set: { text, truncated, generatedAt } }).run();
  return { state: 'generated', text, truncated, generatedAt };
}
