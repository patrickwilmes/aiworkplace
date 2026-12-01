import path from 'node:path';
import { InboxMergeRequest } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { links } from './db/schema.ts';
import type { OpenMergeRequest, OpenMergeRequestListing } from './forge.ts';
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

const attachedKeys = (ctx: AppContext): Set<string> => {
  const keys = new Set<string>();
  for (const l of ctx.db.db.select({ repoPath: links.repoPath, mrRef: links.mrRef }).from(links).all()) {
    const ref = parseMrRef(l.mrRef);
    if (ref) keys.add(`${l.repoPath}\n${ref.forge}\n${ref.number}`);
  }
  return keys;
};

/** Lists open Merge Requests live through the forge CLIs; nothing is stored (ADR 0003). */
export async function discoverMergeRequests(ctx: AppContext, now = Date.now()): Promise<DiscoveryResult> {
  const since = new Date(now - DISCOVERY_WINDOW_DAYS * 86_400_000).toISOString();
  const errors: string[] = [];
  const found: InboxMergeRequest[] = [];
  const attached = attachedKeys(ctx);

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
        if (attached.has(`${repoPath}\n${forge}\n${mr.number}`)) continue;
        const kind = classify(mr, listing, gitEmail);
        if (!kind) continue;
        found.push(InboxMergeRequest.parse({
          forge, repoPath, repoName: name, number: mr.number, title: mr.title, url: mr.url, draft: mr.draft,
          sourceBranch: mr.sourceBranch, author: mr.authorLogin, kind, updatedAt: mr.updatedAt,
        }));
      }
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { mergeRequests: found, error: errors.length ? errors.join('\n') : null };
}
