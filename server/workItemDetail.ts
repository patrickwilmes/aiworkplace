import { asc, eq } from 'drizzle-orm';
import type { DetailMergeRequest, WorkItemDetail } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { getDescription } from './descriptions.ts';
import { links } from './db/schema.ts';
import { listReferences } from './references.ts';
import { parseMrRef } from './worktrees.ts';

/** Description, References and Merge Requests of a Work Item. State is read live; an unreachable Forge leaves it null. */
export async function workItemDetail(ctx: AppContext, workItemId: number): Promise<WorkItemDetail> {
  const rows = ctx.db.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(asc(links.id)).all();
  const mergeRequests = await Promise.all(
    rows.flatMap((row) => {
      const mr = parseMrRef(row.mrRef);
      return mr ? [{ row, mr }] : [];
    }).map(async ({ row, mr }): Promise<DetailMergeRequest> => {
      const base = { linkId: row.id, forge: mr.forge, number: mr.number, url: mr.url };
      try {
        return { ...base, state: (await ctx.mrViews.view(row.id)).mr.state };
      } catch {
        return { ...base, state: null };
      }
    }),
  );
  return { description: getDescription(ctx, workItemId), references: listReferences(ctx.db, workItemId), mergeRequests };
}
