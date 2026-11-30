import { and, eq, inArray, sql } from 'drizzle-orm';
import type { InboxTicket } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { inboxTickets, workItems } from './db/schema.ts';
import { ticketUrl, type JiraTicket } from './jira.ts';

/** Upserts the fetched tickets; anything not returned this time leaves the Inbox. Dismissals persist. */
export function storeSync(d: Db, host: string, tickets: JiraTicket[], now = Date.now()): void {
  d.sqlite.transaction(() => {
    d.db.update(inboxTickets).set({ seen: false }).run();
    for (const t of tickets) {
      d.db.insert(inboxTickets)
        .values({ key: t.key, summary: t.summary, status: t.status, url: ticketUrl(host, t.key), seen: true, fetchedAt: now })
        .onConflictDoUpdate({
          target: inboxTickets.key,
          set: { summary: t.summary, status: t.status, url: ticketUrl(host, t.key), seen: true, fetchedAt: now },
        })
        .run();
    }
  })();
}

/** Inbox = seen in the last sync, not dismissed, and not yet linked to a Work Item. */
export function listInbox({ db }: Db): InboxTicket[] {
  return db
    .select({ key: inboxTickets.key, summary: inboxTickets.summary, status: inboxTickets.status, url: inboxTickets.url, fetchedAt: inboxTickets.fetchedAt })
    .from(inboxTickets)
    .where(
      and(
        eq(inboxTickets.seen, true),
        eq(inboxTickets.dismissed, false),
        sql`not exists (select 1 from ${workItems} where lower(${workItems.jiraKey}) = lower(${inboxTickets.key}))`,
      ),
    )
    .orderBy(inboxTickets.key)
    .all();
}

export function getTicket({ db }: Db, key: string) {
  return db.select().from(inboxTickets).where(sql`lower(${inboxTickets.key}) = lower(${key})`).get() ?? null;
}

export function dismissTicket({ db }: Db, key: string): boolean {
  return db.update(inboxTickets).set({ dismissed: true }).where(sql`lower(${inboxTickets.key}) = lower(${key})`).run().changes > 0;
}

/** Jira status snapshots for linked Work Items, by lower-cased Jira key. */
export function jiraStatusMap({ db }: Db, keys: string[]): Map<string, string> {
  const wanted = [...new Set(keys.map((k) => k.toLowerCase()))];
  if (!wanted.length) return new Map();
  const rows = db.select({ key: inboxTickets.key, status: inboxTickets.status }).from(inboxTickets)
    .where(inArray(sql`lower(${inboxTickets.key})`, wanted)).all();
  return new Map(rows.map((r) => [r.key.toLowerCase(), r.status]));
}
