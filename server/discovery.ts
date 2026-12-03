import path from 'node:path';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { InboxMergeRequest } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { dismissedMergeRequests, inboxTickets, links, workItems } from './db/schema.ts';
import type { OpenMergeRequest, OpenMergeRequestListing } from './forge.ts';
import { recordChange } from './workItems.ts';
import { isDirectory } from './launch.ts';
import { repoForge } from './push.ts';
import { managedMap } from './repos.ts';
import { parseMrRef } from './worktrees.ts';

export const DISCOVERY_WINDOW_DAYS = 90;

export type MrKind = 'authored' | 'review-request';

/**
 * Authored = the author is the user, or any commit was authored by one of the user's emails.
 * Review Request = assigned to the user (assignee or requested reviewer) and not authored by them.
 * Anything else is not the user's concern and is dropped.
 */
export function classify(mr: OpenMergeRequest, listing: OpenMergeRequestListing, gitEmail: string | null): MrKind | null {
  const mine = new Set([...listing.viewer.emails, ...(gitEmail ? [gitEmail] : [])].map((e) => e.trim().toLowerCase()).filter(Boolean));
  const login = listing.viewer.login.toLowerCase();
  if (mr.authorLogin.toLowerCase() === login) return 'authored';
  if (mr.commits.some((c) => c.authorEmails.some((e) => mine.has(e.trim().toLowerCase())))) return 'authored';
  if (mr.assigneeLogins.some((a) => a.toLowerCase() === login)) return 'review-request';
  return null;
}

export interface DiscoveryResult {
  mergeRequests: InboxMergeRequest[];
  /** Why discovery was partly or wholly skipped, or null. Never fatal. */
  error: string | null;
}

const mrKey = (repoPath: string, forge: string, number: number) => `${repoPath}\n${forge}\n${number}`;

const attachedKeys = (ctx: AppContext): Set<string> => {
  const keys = new Set<string>();
  for (const l of ctx.db.db.select({ repoPath: links.repoPath, mrRef: links.mrRef }).from(links).all()) {
    const ref = parseMrRef(l.mrRef);
    if (ref) keys.add(mrKey(l.repoPath, ref.forge, ref.number));
  }
  return keys;
};

const dismissedKeys = (ctx: AppContext): Set<string> =>
  new Set(ctx.db.db.select().from(dismissedMergeRequests).all().map((d) => mrKey(d.repoPath, d.forge, d.number)));

/** Drops an MR from the in-memory Inbox until the next discovery. */
export function forgetMergeRequest(ctx: AppContext, repoPath: string, forge: string, number: number): void {
  if (ctx.discovered) {
    ctx.discovered = {
      ...ctx.discovered,
      mergeRequests: ctx.discovered.mergeRequests.filter((m) => mrKey(m.repoPath, m.forge, m.number) !== mrKey(repoPath, forge, number)),
    };
  }
}

export function dismissMergeRequest(ctx: AppContext, repoPath: string, forge: string, number: number, now = Date.now()): void {
  ctx.db.db.insert(dismissedMergeRequests).values({ repoPath, forge, number, dismissedAt: now }).onConflictDoNothing().run();
  forgetMergeRequest(ctx, repoPath, forge, number);
}

const JIRA_KEY_RE = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?![0-9])/gi;

/**
 * The Jira key an MR refers to in its branch or commits. A key written in upper case counts as is;
 * a lower-case one (typical in branch names) counts only when it names a Ticket the app already knows.
 */
export function findJiraKey(ctx: AppContext, mr: { sourceBranch: string; commitMessages: string[] }): string | null {
  const found = [mr.sourceBranch, ...mr.commitMessages].flatMap((t) => t.match(JIRA_KEY_RE) ?? []);
  if (!found.length) return null;
  const known = new Set([
    ...ctx.db.db.select({ key: inboxTickets.key }).from(inboxTickets).all().map((t) => t.key),
    ...ctx.db.db.select({ key: workItems.jiraKey }).from(workItems).all().flatMap((w) => (w.key ? [w.key] : [])),
  ].map((k) => k.toUpperCase()));
  const candidates = found.filter((k) => k === k.toUpperCase() || known.has(k.toUpperCase())).map((k) => k.toUpperCase());
  return candidates.find((k) => known.has(k)) ?? candidates[0] ?? null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when `key` appears in `text` as a whole Jira key (ABC-1 does not match ABC-12). */
const containsKey = (text: string, key: string) => new RegExp(`(^|[^A-Za-z0-9])${escapeRe(key)}(?![0-9])`, 'i').test(text);

/**
 * Attaches an Authored MR to one Link: the Link on the same branch first, then the Work Item whose
 * Jira key is in the branch or any commit (via a new branch-only Link). Returns whether it attached.
 */
function attachAuthored(ctx: AppContext, repoPath: string, forge: string, mr: OpenMergeRequest, now: number): boolean {
  const { db } = ctx.db;
  const mrRef = JSON.stringify({ forge, number: mr.number, url: mr.url });
  const byBranch = db.select({ id: links.id, workItemId: links.workItemId }).from(links)
    .where(and(eq(links.repoPath, repoPath), eq(links.branch, mr.sourceBranch), isNull(links.mrRef))).orderBy(links.id).get();
  if (byBranch) {
    db.update(links).set({ mrRef }).where(eq(links.id, byBranch.id)).run();
    recordChange(ctx.db, byBranch.workItemId, 'mr_linked', now);
    return true;
  }
  const texts = [mr.sourceBranch, ...mr.commits.map((c) => c.message)];
  const item = db.select({ id: workItems.id, jiraKey: workItems.jiraKey }).from(workItems)
    .where(ne(workItems.status, 'Archived')).orderBy(workItems.id).all()
    .find((w) => w.jiraKey && texts.some((t) => containsKey(t, w.jiraKey!)));
  if (!item) return false;
  const existing = db.select({ id: links.id }).from(links)
    .where(and(eq(links.workItemId, item.id), eq(links.repoPath, repoPath), eq(links.branch, mr.sourceBranch))).get();
  if (existing) return false;
  db.insert(links).values({ workItemId: item.id, repoPath, branch: mr.sourceBranch, worktreePath: null, mrRef, createdAt: now }).run();
  recordChange(ctx.db, item.id, 'mr_linked', now);
  return true;
}

/** Lists open Merge Requests live through the forge CLIs; nothing is stored (ADR 0003). */
export async function discoverMergeRequests(ctx: AppContext, now = Date.now()): Promise<DiscoveryResult> {
  const since = new Date(now - DISCOVERY_WINDOW_DAYS * 86_400_000).toISOString();
  const errors: string[] = [];
  const found: InboxMergeRequest[] = [];
  const attached = attachedKeys(ctx);
  const dismissed = dismissedKeys(ctx);

  for (const repoPath of managedMap(ctx.db).keys()) {
    if (!isDirectory(repoPath)) continue;
    const name = path.basename(repoPath);
    try {
      const forge = await repoForge(ctx, repoPath);
      if (forge === 'unknown') continue;
      const adapter = forge === 'gitlab' ? ctx.glab : ctx.gh;
      if ((await adapter.version()) === null) {
        errors.push(`\`${adapter.cli}\` is not installed, so Merge Requests in ${name} were not checked.`);
        continue;
      }
      const email = await ctx.runner.run('git', ['config', 'user.email'], { cwd: repoPath, timeoutMs: 10_000 });
      const gitEmail = email.exitCode === 0 ? email.stdout.trim() || null : null;
      const listing = await adapter.listOpenMergeRequests(repoPath, since);
      for (const mr of listing.mergeRequests) {
        if (Date.parse(mr.updatedAt) < Date.parse(since)) continue;
        const key = mrKey(repoPath, forge, mr.number);
        if (attached.has(key) || dismissed.has(key)) continue;
        const kind = classify(mr, listing, gitEmail);
        if (!kind) continue;
        if (kind === 'authored' && attachAuthored(ctx, repoPath, forge, mr, now)) {
          attached.add(mrKey(repoPath, forge, mr.number));
          continue;
        }
        found.push(InboxMergeRequest.parse({
          forge, repoPath, repoName: name, number: mr.number, title: mr.title, url: mr.url, draft: mr.draft,
          sourceBranch: mr.sourceBranch, author: mr.authorLogin, kind, updatedAt: mr.updatedAt,
          commitMessages: mr.commits.map((c) => c.message),
        }));
      }
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { mergeRequests: found, error: errors.length ? errors.join('\n') : null };
}
