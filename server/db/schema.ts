import { sqliteTable, integer, text, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';

// Placeholder table so the migration runner has something real to apply.
// Domain tables arrive with their tickets (see docs/tickets).
export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const workItems = sqliteTable('work_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  title: text('title').notNull(),
  status: text('status').notNull().default('Inbox'),
  jiraKey: text('jira_key'),
  notesMd: text('notes_md').notNull().default(''),
  specPath: text('spec_path'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastActivityAt: integer('last_activity_at').notNull(),
});

export const todos = sqliteTable('todos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  done: integer('done', { mode: 'boolean' }).notNull().default(false),
  order: integer('order').notNull(),
});

/** Cached Jira ticket snapshots: the only forge-like data we persist, since Jira has no local source. */
export const inboxTickets = sqliteTable('inbox_tickets', {
  key: text('key').primaryKey(),
  summary: text('summary').notNull(),
  status: text('status').notNull(),
  url: text('url').notNull(),
  dismissed: integer('dismissed', { mode: 'boolean' }).notNull().default(false),
  /** True while the ticket was returned by the most recent successful sync. */
  seen: integer('seen', { mode: 'boolean' }).notNull().default(true),
  fetchedAt: integer('fetched_at').notNull(),
});

/** Permanently dismissed Inbox Merge Requests, keyed by Repository, Forge and number (ADR 0003). */
export const dismissedMergeRequests = sqliteTable(
  'dismissed_merge_requests',
  {
    repoPath: text('repo_path').notNull(),
    forge: text('forge').notNull(),
    number: integer('number').notNull(),
    dismissedAt: integer('dismissed_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoPath, t.forge, t.number] })],
);

export const managedRepos = sqliteTable('managed_repos', {
  path: text('path').primaryKey(),
  branchPrefix: text('branch_prefix').notNull().default(''),
  baseBranch: text('base_branch'),
  forgeOverride: text('forge_override'),
  createdAt: integer('created_at').notNull(),
});

/** The user's resolution of an Ambiguous Checkout. Never inferred, only recorded. */
export const checkoutDecisions = sqliteTable('checkout_decisions', {
  path: text('path').primaryKey(),
  decision: text('decision').notNull(),
  worktreeOf: text('worktree_of'),
  decidedAt: integer('decided_at').notNull(),
});

/**
 * A Work Item's tuple (repo, branch, worktree). Only the identifiers are stored; everything
 * else about the worktree is read live from git (ADR-0001).
 */
export const links = sqliteTable(
  'links',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
    repoPath: text('repo_path').notNull(),
    branch: text('branch').notNull(),
    worktreePath: text('worktree_path'),
    mrRef: text('mr_ref'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('links_work_item_repo_branch').on(t.workItemId, t.repoPath, t.branch),
    uniqueIndex('links_worktree_path').on(t.worktreePath),
  ],
);

/** What was preserved when a Work Item was archived. The files live in `archiveDir`. */
export const archiveRecords = sqliteTable('archive_records', {
  workItemId: integer('work_item_id').primaryKey().references(() => workItems.id, { onDelete: 'cascade' }),
  archivedAt: integer('archived_at').notNull(),
  archiveDir: text('archive_dir').notNull(),
  summaryJson: text('summary_json').notNull(),
});

/** A user-curated, titled web address on a Work Item. Not a Link (the repo/branch tuple). */
export const references = sqliteTable(
  'references',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    url: text('url').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('references_work_item_url').on(t.workItemId, t.url)],
);

/** One ticked Checklist Item on a Work Item. Which items exist comes from the live templates in Settings. */
export const checklistTicks = sqliteTable(
  'checklist_ticks',
  {
    workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    tickedAt: integer('ticked_at').notNull(),
  },
  (t) => [uniqueIndex('checklist_ticks_pk').on(t.workItemId, t.itemId)],
);

/** A Status a forward jump skipped or left with unticked items, acknowledged on purpose. Skipped Status is derived from these plus live ticks. */
export const skipAcknowledgements = sqliteTable(
  'skip_acknowledgements',
  {
    workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    acknowledgedAt: integer('acknowledged_at').notNull(),
  },
  (t) => [uniqueIndex('skip_acknowledgements_pk').on(t.workItemId, t.status)],
);

/** An ordered, named list of Work Items the user works through in order. */
export const queues = sqliteTable('queues', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
  /** Set once every Work Item in the Queue is Done; the Queue then leaves the active view. */
  finishedAt: integer('finished_at'),
});

/** A Work Item's place in a Queue. A Work Item is in at most one Queue. */
export const queueItems = sqliteTable('queue_items', {
  workItemId: integer('work_item_id').primaryKey().references(() => workItems.id, { onDelete: 'cascade' }),
  queueId: integer('queue_id').notNull().references(() => queues.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  deferred: integer('deferred', { mode: 'boolean' }).notNull().default(false),
});

/** A period the user starts and ends by hand. At most one has no endedAt. */
export const sprints = sqliteTable('sprints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Null means the name is derived from the date range. */
  name: text('name'),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
});

/** A timestamped change to a Work Item, recorded always; entries older than about 30 days are pruned. */
export const workItemChanges = sqliteTable('work_item_changes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
  at: integer('at').notNull(),
  kind: text('kind').notNull(),
  /** Set for status changes only. */
  toStatus: text('to_status'),
});

/** A Work Item the user added to a Sprint by hand. Members are persisted per Sprint. */
export const sprintMembers = sqliteTable('sprint_members', {
  sprintId: integer('sprint_id').notNull().references(() => sprints.id, { onDelete: 'cascade' }),
  workItemId: integer('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.sprintId, t.workItemId] })]);

/** The latest generated description of what was done on a Work Item. */
export const workItemDescriptions = sqliteTable('work_item_descriptions', {
  workItemId: integer('work_item_id').primaryKey().references(() => workItems.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  truncated: integer('truncated', { mode: 'boolean' }).notNull(),
  generatedAt: integer('generated_at').notNull(),
});

/** The frozen, read-only record made when a Sprint ends. `content` is the JSON of a DashboardView. */
export const sprintSnapshots = sqliteTable('sprint_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sprintId: integer('sprint_id').notNull().unique().references(() => sprints.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
  content: text('content').notNull(),
});

/** The single latest Daily Agenda (row id is always 1): Markdown text, when it was made, the window it covers and the model used. */
export const dailyAgenda = sqliteTable('daily_agenda', {
  id: integer('id').primaryKey(),
  text: text('text').notNull(),
  generatedAt: integer('generated_at').notNull(),
  windowStart: integer('window_start').notNull(),
  model: text('model').notNull(),
});
