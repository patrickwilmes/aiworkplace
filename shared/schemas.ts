import { z } from 'zod';

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  time: z.string(),
  db: z.object({ schemaVersion: z.number().int().nonnegative() }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const SseEvent = z.object({
  type: z.string(),
  data: z.unknown().optional(),
});
export type SseEvent = z.infer<typeof SseEvent>;

// ---------- Settings (ticket 002) ----------

export const DEFAULT_JQL = 'assignee = currentUser() AND resolution = Unresolved';

/** A launch command is an argv template; `{path}` is replaced per argument, never shell-interpolated. */
const ArgvTemplate = z
  .array(z.string().min(1))
  .min(1)
  .refine((a) => !a[0]!.includes('{path}'), 'The program (first word) cannot contain {path}');

/** An extra Jira field sent with every created Ticket. `value` is raw JSON, sent exactly as typed. */
export const TicketDefault = z.object({
  label: z.string().trim().min(1, 'Each Ticket Default needs a label'),
  fieldId: z.string().trim().min(1, 'Each Ticket Default needs a Jira field ID'),
  value: z.string().refine((v) => {
    try {
      JSON.parse(v);
      return true;
    } catch {
      return false;
    }
  }, 'Value must be valid JSON (e.g. "text", 42, {"id": "10001"})'),
});
export type TicketDefault = z.infer<typeof TicketDefault>;

export const Settings = z.object({
  projectsRoot: z.string().min(1),
  gitlabHosts: z.array(z.string().min(1)),
  jiraHost: z.string(),
  /** Jira Cloud uses email + API token (Basic). Leave empty for a self-hosted bearer PAT. */
  jiraEmail: z.string(),
  jiraJql: z.string().min(1),
  /** Ticket Defaults: app-wide, static fields for every Jira Ticket the app creates. */
  jiraProject: z.string().default(''),
  jiraIssueType: z.string().default(''),
  jiraTicketDefaults: z.array(TicketDefault).default([]),
  launchTerminal: ArgvTemplate,
  launchClaude: ArgvTemplate,
  stalenessDays: z.number().int().min(1).max(365),
  pollIntervalMinutes: z.number().int().min(1).max(120),
  /** Switches the optional Awaiting Deploy Status (after Testing) on or off. */
  awaitingDeployEnabled: z.boolean(),
  /** Opt-in Sprint Review mode: adds the Dashboard. Cannot be switched off while a Sprint is active. */
  sprintReviewEnabled: z.boolean().default(false),
  /** Opt-in Daily Agenda: adds a menu item and page. Independent of Sprint Review. */
  dailyAgendaEnabled: z.boolean().default(false),
  /** Local Ollama used to describe what was done in a Sprint. No cloud model is ever used (ADR 0006). */
  ollamaHost: z.string().min(1).default('localhost:11434'),
  ollamaModel: z.string().min(1).default('llama3.2'),
  /** Status Checklist templates per Status (never Archived). Edited only via the checklist endpoint. */
  checklists: z.record(z.string(), z.array(z.object({ id: z.string().min(1), text: z.string().min(1) }))).default({}),
});
export type Settings = z.infer<typeof Settings>;

/** What the API returns: settings plus whether Jira and feedback tokens exist. The token itself is never returned. */
export const SettingsResponse = Settings.extend({ jiraTokenSet: z.boolean(), feedbackTokenSet: z.boolean() });
export type SettingsResponse = z.infer<typeof SettingsResponse>;

export const JiraTokenBody = z.object({ token: z.string().min(1).max(4096) });
export const FeedbackTokenBody = JiraTokenBody;

// ---------- In-app Feedback ----------

export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_DESCRIPTION_MAX = 5000;

export const FeedbackBody = z.object({
  title: z.string().trim().min(1, 'Title is required').max(FEEDBACK_TITLE_MAX, `Title must be at most ${FEEDBACK_TITLE_MAX} characters`),
  description: z.string().trim().min(1, 'Description is required').max(FEEDBACK_DESCRIPTION_MAX, `Description must be at most ${FEEDBACK_DESCRIPTION_MAX} characters`),
  bug: z.boolean(),
});
export type FeedbackBody = z.infer<typeof FeedbackBody>;

export const FeedbackResponse = z.object({ url: z.string(), number: z.number().int() });
export type FeedbackResponse = z.infer<typeof FeedbackResponse>;

/** Whether in-app Feedback can be filed. Never carries the token. */
export const FeedbackStatus = z.object({ configured: z.boolean() });
export type FeedbackStatus = z.infer<typeof FeedbackStatus>;

// ---------- Setup health (ticket 002) ----------

export const ToolId = z.enum(['git', 'glab', 'gh', 'code']);
export type ToolId = z.infer<typeof ToolId>;

export const ToolCheck = z.object({
  id: ToolId,
  installed: z.boolean(),
  version: z.string().nullable(),
  /** Forge CLIs only: false when the installed version is older than the range we test against. */
  supported: z.boolean().nullable().optional(),
  supportedFrom: z.string().optional(),
  /** Only for forge CLIs: undefined for git/code. */
  auth: z.object({ ok: z.boolean(), detail: z.string() }).optional(),
  /** Human-readable fix, present when something is missing or unauthenticated. */
  fix: z.string().nullable(),
});
export type ToolCheck = z.infer<typeof ToolCheck>;

export const Feature = z.enum(['git', 'gitlab', 'github', 'vscode', 'jira']);
export type Feature = z.infer<typeof Feature>;

export const FeatureState = z.object({
  feature: Feature,
  available: z.boolean(),
  /** Inline explanation to render where the feature would appear. Null when available. */
  reason: z.string().nullable(),
});
export type FeatureState = z.infer<typeof FeatureState>;

export const SetupResponse = z.object({
  tools: z.array(ToolCheck),
  jira: z.object({
    configured: z.boolean(),
    tokenSet: z.boolean(),
    /** Outcome of the most recent sync attempt this session; null if none yet. */
    lastSync: z.object({ ok: z.boolean(), message: z.string(), at: z.number() }).nullable(),
  }),
  features: z.array(FeatureState),
});
export type SetupResponse = z.infer<typeof SetupResponse>;

// ---------- Work Items (ticket 005) ----------

export const WORK_ITEM_STATUSES = [
  'Inbox',
  'Specifying',
  'Ready',
  'In progress',
  'In review',
  'Testing',
  'Awaiting Deploy',
  'Done',
  'Archived',
] as const;
export const WorkItemStatus = z.enum(WORK_ITEM_STATUSES);
export type WorkItemStatus = z.infer<typeof WorkItemStatus>;

/** Statuses in lifecycle order; Awaiting Deploy is present only while enabled. Archived is included last. */
export const effectiveStatuses = (awaitingDeployEnabled: boolean): WorkItemStatus[] =>
  WORK_ITEM_STATUSES.filter((s) => s !== 'Awaiting Deploy' || awaitingDeployEnabled);

export const WorkItem = z.object({
  id: z.number().int(),
  key: z.string(),
  title: z.string(),
  status: WorkItemStatus,
  jiraKey: z.string().nullable(),
  /** Jira status snapshot of the linked Ticket, for information only. */
  jiraStatus: z.string().nullable(),
  notesMd: z.string(),
  specPath: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastActivityAt: z.number(),
});
export type WorkItem = z.infer<typeof WorkItem>;

const Key = z
  .string()
  .trim()
  .min(1, 'Key is required')
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Key may contain letters, digits, ".", "_" and "-" only');
const Title = z.string().trim().min(1, 'Title is required').max(300);
const OptionalJiraKey = z
  .string()
  .trim()
  .max(64)
  .nullish()
  .transform((v) => (v ? v : null));

/** `Archived` is reached only through the Archive flow, never by picking it. */
const SettableStatus = WorkItemStatus.refine((s) => s !== 'Archived', 'Use the Archive action to archive a Work Item');

/** The Statuses whose incomplete checklists the user acknowledges skipping with a forward jump. */
const AcknowledgedSkips = z.array(WorkItemStatus).max(16).default([]);

export const CreateWorkItemBody = z.object({
  key: Key,
  title: Title,
  status: SettableStatus.default('Inbox'),
  jiraKey: OptionalJiraKey,
  acknowledgedSkips: AcknowledgedSkips,
});
export type CreateWorkItemBody = z.infer<typeof CreateWorkItemBody>;

export const UpdateWorkItemBody = z
  .object({
    title: Title,
    status: SettableStatus,
    jiraKey: OptionalJiraKey,
    acknowledgedSkips: AcknowledgedSkips,
    notesMd: z.string().max(200_000),
    specPath: z
      .string()
      .trim()
      .max(1024)
      .nullish()
      .transform((v) => (v ? v : null)),
  })
  .partial();
export type UpdateWorkItemBody = z.infer<typeof UpdateWorkItemBody>;

export const CreateJiraTicketBody = z.object({
  title: Title,
  description: z.string().max(50_000).default(''),
});

export const WorkItemList = z.array(WorkItem);

export const ApiError = z.object({
  error: z.string(),
  message: z.string().optional(),
  incomplete: z.array(z.object({ status: z.string(), openItems: z.array(z.string()) })).optional(),
});

// ---------- Notes and to-dos (ticket 006) ----------

export const Todo = z.object({
  id: z.number().int(),
  workItemId: z.number().int(),
  text: z.string(),
  done: z.boolean(),
  order: z.number().int(),
});
export type Todo = z.infer<typeof Todo>;
export const TodoList = z.array(Todo);

export const CreateTodoBody = z.object({ text: z.string().trim().min(1, 'To-do text is required').max(500) });
export const UpdateTodoBody = z
  .object({ text: z.string().trim().min(1, 'To-do text is required').max(500), done: z.boolean() })
  .partial();
export const ReorderTodosBody = z.object({ ids: z.array(z.number().int()) });

// ---------- Scanner (ticket 003) ----------

export const Forge = z.enum(['gitlab', 'github', 'unknown']);
export type Forge = z.infer<typeof Forge>;

export const WorktreeInfo = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  isMain: z.boolean(),
  bare: z.boolean(),
  detached: z.boolean(),
  locked: z.boolean(),
  prunable: z.boolean(),
});
export type WorktreeInfo = z.infer<typeof WorktreeInfo>;

export const ManagedConfig = z.object({
  branchPrefix: z.string(),
  baseBranch: z.string().nullable(),
  forgeOverride: Forge.nullable(),
});
export type ManagedConfig = z.infer<typeof ManagedConfig>;

export const AMBIGUITY_KINDS = [
  'stray_worktree',
  'orphaned_worktree',
  'main_missing',
  'prunable_worktree',
  'nested_repo',
  'broken_git',
] as const;
export const AmbiguityKind = z.enum(AMBIGUITY_KINDS);
export type AmbiguityKind = z.infer<typeof AmbiguityKind>;

export const CheckoutDecision = z.enum(['repository', 'worktree', 'ignore']);
export type CheckoutDecision = z.infer<typeof CheckoutDecision>;

export const AmbiguousCheckout = z.object({
  path: z.string(),
  name: z.string(),
  kind: AmbiguityKind,
  /** Why the scan cannot classify this directory, in plain words. Distinct per kind. */
  explanation: z.string(),
  /** The main checkout this directory seems to belong to, when it can be read from git metadata. */
  mainPath: z.string().nullable(),
  /** Which resolutions make sense for this kind. */
  options: z.array(CheckoutDecision),
  decision: z.object({ decision: CheckoutDecision, worktreeOf: z.string().nullable() }).nullable(),
});
export type AmbiguousCheckout = z.infer<typeof AmbiguousCheckout>;

export const DecideCheckoutBody = z.object({
  path: z.string().min(1),
  decision: CheckoutDecision,
  worktreeOf: z.string().min(1).nullish(),
});

/** Conservative git ref fragment: no spaces, no `..`, no leading `-`. */
const RefPart = z
  .string()
  .trim()
  .max(120)
  .regex(/^[A-Za-z0-9._/-]*$/, 'Use letters, digits, ".", "_", "-" and "/" only')
  .refine((v) => !v.includes('..') && !v.startsWith('-') && !v.includes('//') && !v.endsWith('.lock'), 'Not a valid branch name');

export const ManageRepoBody = z.object({
  path: z.string().min(1),
  branchPrefix: RefPart.default(''),
  baseBranch: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v ? v : null))
    .pipe(RefPart.min(1).nullable()),
  forgeOverride: Forge.nullish().transform((v) => v ?? null),
});
export type ManageRepoBody = z.infer<typeof ManageRepoBody>;

export const RepositoryInfo = z.object({
  path: z.string(),
  name: z.string(),
  branch: z.string().nullable(),
  forge: Forge,
  remoteUrl: z.string().nullable(),
  remoteHost: z.string().nullable(),
  /** Linked worktrees only (the main checkout is not counted). */
  worktreeCount: z.number().int().nonnegative(),
  worktrees: z.array(WorktreeInfo),
  /** Set when git could not be queried for this repository. */
  error: z.string().nullable(),
  /** Non-null when the user opted this Repository in to Work Item features. */
  managed: ManagedConfig.nullable(),
});
export type RepositoryInfo = z.infer<typeof RepositoryInfo>;

export const ScanResult = z.object({
  projectsRoot: z.string(),
  scannedAt: z.number(),
  cached: z.boolean(),
  repositories: z.array(RepositoryInfo),
  ambiguous: z.array(AmbiguousCheckout),
});
export type ScanResult = z.infer<typeof ScanResult>;

// ---------- Jira Inbox (ticket 015) ----------

export const InboxTicket = z.object({
  key: z.string(),
  summary: z.string(),
  status: z.string(),
  url: z.string(),
  fetchedAt: z.number(),
});
export type InboxTicket = z.infer<typeof InboxTicket>;

export const InboxMergeRequest = z.object({
  forge: z.enum(['gitlab', 'github']),
  repoPath: z.string(),
  repoName: z.string(),
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  draft: z.boolean(),
  sourceBranch: z.string(),
  author: z.string(),
  /** 'authored' = the user's own work; 'review-request' = assigned to the user for review. */
  kind: z.enum(['authored', 'review-request']),
  updatedAt: z.string(),
  /** Commit messages, used to find a Jira key when creating a Work Item. */
  commitMessages: z.array(z.string()).default([]),
});
export type InboxMergeRequest = z.infer<typeof InboxMergeRequest>;

export const InboxResponse = z.object({
  tickets: z.array(InboxTicket),
  mergeRequests: z.array(InboxMergeRequest),
  /** Set when Merge Request discovery could not run (missing or unauthenticated CLI); Tickets are unaffected. */
  mergeRequestsError: z.string().nullable(),
  lastSync: z.object({ ok: z.boolean(), message: z.string(), at: z.number() }).nullable(),
});
export type InboxResponse = z.infer<typeof InboxResponse>;

export const InboxMergeRequestRef = z.object({
  repoPath: z.string().min(1),
  forge: z.enum(['gitlab', 'github']),
  number: z.number().int(),
});
export type InboxMergeRequestRef = z.infer<typeof InboxMergeRequestRef>;

export const CreateFromMergeRequestBody = InboxMergeRequestRef.extend({ status: WorkItemStatus.default('In review') });

export const LinkTicketBody = z.object({ workItemId: z.number().int() });

// ---------- Links and worktrees (ticket 007) ----------

export const LinkState = z.enum(['ok', 'dangling']);
export const DanglingReason = z.enum(['repo_missing', 'repo_unreadable', 'worktree_missing', 'worktree_unregistered']);
export type DanglingReason = z.infer<typeof DanglingReason>;

export const WorktreeStatus = z.object({
  dirty: z.boolean(),
  staged: z.number().int().nonnegative(),
  unstaged: z.number().int().nonnegative(),
  untracked: z.number().int().nonnegative(),
  conflicted: z.number().int().nonnegative(),
  /** Commits on this branch that exist on no remote. */
  unpushed: z.number().int().nonnegative().nullable(),
  /** Compared against the upstream if the branch has one, otherwise against the base branch. */
  compare: z.enum(['upstream', 'base']).nullable(),
  compareRef: z.string().nullable(),
  ahead: z.number().int().nonnegative().nullable(),
  behind: z.number().int().nonnegative().nullable(),
  readAt: z.number(),
});
export type WorktreeStatus = z.infer<typeof WorktreeStatus>;

export const MergeRequestRef = z.object({ forge: Forge, number: z.number().int(), url: z.string() });
export type MergeRequestRef = z.infer<typeof MergeRequestRef>;

export const Link = z.object({
  id: z.number().int(),
  workItemId: z.number().int(),
  repoPath: z.string(),
  repoName: z.string(),
  branch: z.string(),
  worktreePath: z.string().nullable(),
  mrRef: z.string().nullable(),
  /** Parsed `mrRef`: the Merge Request opened for this branch, if any. */
  mr: MergeRequestRef.nullable(),
  /** Live check against git: 'dangling' when the repo or worktree no longer exists. */
  state: LinkState,
  reason: DanglingReason.nullable(),
  /** Branch currently checked out in the worktree, read live; differs from `branch` if it was switched. */
  liveBranch: z.string().nullable(),
  managed: z.boolean(),
  /** Live git status; null when the link is dangling or git could not be read. */
  status: WorktreeStatus.nullable(),
});
export type Link = z.infer<typeof Link>;
export const LinkList = z.array(Link);

export const CreateWorktreeBody = z.object({
  repoPath: z.string().min(1),
  branch: z.string().trim().min(1).max(250).optional(),
  existingBranch: z.string().trim().min(1).max(250).optional(),
}).refine((b) => !(b.branch && b.existingBranch), { message: 'Choose either a new branch name or an existing branch, not both.' });

export const BranchEntry = z.object({
  name: z.string(),
  local: z.boolean(),
  remote: z.boolean(),
  disabled: z.boolean(),
  /** Why the branch cannot be picked; null when selectable. */
  reason: z.string().nullable(),
});
export type BranchEntry = z.infer<typeof BranchEntry>;
export const BranchList = z.object({
  branches: z.array(BranchEntry),
  /** Set when a requested `git fetch origin` failed; the list is then the stale local view. */
  fetchError: z.string().nullable(),
});
export type BranchList = z.infer<typeof BranchList>;
export const AttachWorktreeBody = z.object({ repoPath: z.string().min(1), worktreePath: z.string().min(1) });

export const LAUNCH_TARGETS = ['vscode', 'terminal', 'claude'] as const;
export const LaunchTarget = z.enum(LAUNCH_TARGETS);
export type LaunchTarget = z.infer<typeof LaunchTarget>;
export const LaunchBody = z.object({ target: LaunchTarget });

// ---------- Diffs, commits, changes (tickets 009, 010) ----------

export const DiffLine = z.object({
  type: z.enum(['ctx', 'add', 'del', 'meta']),
  text: z.string(),
  oldNo: z.number().int().nullable(),
  newNo: z.number().int().nullable(),
});
export type DiffLine = z.infer<typeof DiffLine>;

export const DiffHunk = z.object({
  /** Stable identity of the hunk's exact text; used to stage a hunk safely. */
  id: z.string(),
  header: z.string(),
  oldStart: z.number().int(),
  oldLines: z.number().int(),
  newStart: z.number().int(),
  newLines: z.number().int(),
  lines: z.array(DiffLine),
});
export type DiffHunk = z.infer<typeof DiffHunk>;

export const DiffFile = z.object({
  path: z.string(),
  oldPath: z.string().nullable(),
  status: z.enum(['added', 'deleted', 'modified', 'renamed']),
  binary: z.boolean(),
  additions: z.number().int(),
  deletions: z.number().int(),
  hunks: z.array(DiffHunk),
});
export type DiffFile = z.infer<typeof DiffFile>;

export const CommitSummary = z.object({
  sha: z.string(),
  shortSha: z.string(),
  author: z.string(),
  date: z.string(),
  subject: z.string(),
  /** True when the commit exists on no remote. */
  unpushed: z.boolean(),
});
export type CommitSummary = z.infer<typeof CommitSummary>;

export const CommitLog = z.object({
  /** The ref the log is relative to (`origin/main`), or null when no base is known (then: last commits). */
  base: z.string().nullable(),
  commits: z.array(CommitSummary),
  truncated: z.boolean(),
});
export type CommitLog = z.infer<typeof CommitLog>;

export const CommitDetail = CommitSummary.extend({
  body: z.string(),
  files: z.array(DiffFile),
});
export type CommitDetail = z.infer<typeof CommitDetail>;

export const ChangedFile = z.object({
  path: z.string(),
  /** Previous path for renames/copies. */
  origPath: z.string().nullable(),
  /** Two-letter porcelain code, e.g. "M.", ".M", "??", "UU". */
  code: z.string(),
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
  conflicted: z.boolean(),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

export const ChangesResponse = z.object({
  branch: z.string().nullable(),
  files: z.array(ChangedFile),
  /** The commit at HEAD, for amend; null on an unborn branch. */
  head: z
    .object({ sha: z.string(), subject: z.string(), body: z.string(), pushed: z.boolean() })
    .nullable(),
});
export type ChangesResponse = z.infer<typeof ChangesResponse>;

export const FileDiffResponse = z.object({ file: DiffFile.nullable() });

export const StageBody = z.object({
  path: z.string().min(1),
  origPath: z.string().min(1).nullish(),
  /** Hunk ids from the diff being viewed. Omit to stage/unstage the whole file. */
  hunks: z.array(z.string()).min(1).optional(),
});
export type StageBody = z.infer<typeof StageBody>;

export const CommitBody = z.object({
  message: z.string().max(20_000).default(''),
  amend: z.boolean().default(false),
});
export type CommitBody = z.infer<typeof CommitBody>;

export const MergeRequestDraft = z.object({
  title: z.string(),
  description: z.string(),
  sourceBranch: z.string(),
  targetBranch: z.string().nullable(),
  forge: Forge,
  /** The branch exists on origin, which is required before a Merge Request can be opened. */
  pushed: z.boolean(),
  /** Why the branch cannot be pushed (protected/default branch), else null. */
  pushBlocked: z.string().nullable(),
});
export type MergeRequestDraft = z.infer<typeof MergeRequestDraft>;

export const CreateMergeRequestBody = z.object({
  title: z.string().trim().min(1, 'A title is required').max(300),
  description: z.string().max(20_000).default(''),
  draft: z.boolean().default(false),
});
export type CreateMergeRequestBody = z.infer<typeof CreateMergeRequestBody>;

// ---------- Archive (ticket 014) ----------

export const ArchivePlanLink = z.object({
  linkId: z.number().int(),
  repoName: z.string(),
  repoPath: z.string(),
  branch: z.string(),
  worktreePath: z.string().nullable(),
  /** `worktree` = has a live worktree to preserve and remove; otherwise nothing happens for this Link. */
  kind: z.enum(['worktree', 'nothing_to_do']),
  headSha: z.string().nullable(),
  dirtyCount: z.number().int(),
  dirtyFiles: z.array(z.object({ path: z.string(), code: z.string() })),
  unpushedCount: z.number().int(),
  unpushedCommits: z.array(z.string()),
  /** Entries git ignores (node_modules, .env, ...). They are NOT saved and are deleted with the worktree. */
  ignoredEntries: z.array(z.string()),
  /** Exactly what will be done for this Link, in order. */
  steps: z.array(z.string()),
  /** Reasons this Link cannot be archived at all (not overridable). */
  problems: z.array(z.string()),
});
export type ArchivePlanLink = z.infer<typeof ArchivePlanLink>;

export const ArchivePlan = z.object({
  workItemKey: z.string(),
  archiveDir: z.string(),
  links: z.array(ArchivePlanLink),
  /** True when any Link has unpushed commits: archiving then needs `allowUnpushed`. */
  needsUnpushedOverride: z.boolean(),
  /** Overridable and hard problems, for display. */
  blockers: z.array(z.string()),
  notes: z.array(z.string()),
  /** Identifies the exact state this plan describes; the archive request must echo it. */
  planHash: z.string(),
});
export type ArchivePlan = z.infer<typeof ArchivePlan>;

export const ArchiveBody = z.object({
  confirm: z.literal(true),
  planHash: z.string().min(1),
  allowUnpushed: z.boolean().default(false),
  /** Delete the local branch after its worktree is removed. Off by default; remote branches are never touched. */
  deleteBranches: z.boolean().default(false),
});
export type ArchiveBody = z.infer<typeof ArchiveBody>;

export const ArchiveStepResult = z.object({
  linkId: z.number().int().nullable(),
  step: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});

export const ArchiveRecord = z.object({
  workItemId: z.number().int(),
  archivedAt: z.number(),
  archiveDir: z.string(),
  results: z.array(ArchiveStepResult),
  links: z.array(z.object({
    repoName: z.string(), branch: z.string(), headSha: z.string().nullable(),
    dir: z.string().nullable(), patchBytes: z.number().int(), hadUnpushed: z.boolean(),
    worktreeRemoved: z.boolean(), branchDeleted: z.boolean(),
  })),
});
export type ArchiveRecord = z.infer<typeof ArchiveRecord>;

// ---------- Delete Worktree ----------

export const DeleteWorktreePlan = ArchivePlanLink.extend({
  /** Hard reasons the delete would be refused right now. */
  blockers: z.array(z.string()),
  /** The Worktree has uncommitted changes; delete is refused unless `allowDirty` is sent. */
  needsDirtyOverride: z.boolean(),
  notes: z.array(z.string()),
  planHash: z.string(),
});
export type DeleteWorktreePlan = z.infer<typeof DeleteWorktreePlan>;

export const DeleteWorktreeBody = z.object({
  planHash: z.string().min(1),
  allowDirty: z.boolean().optional(),
});
export type DeleteWorktreeBody = z.infer<typeof DeleteWorktreeBody>;

// ---------- Merge Request and Pipeline view (ticket 012) ----------

export const CiStatus = z.enum(['success', 'failed', 'running', 'pending', 'canceled', 'skipped', 'manual', 'unknown']);
export type CiStatus = z.infer<typeof CiStatus>;

export const PipelineJob = z.object({
  id: z.string(),
  name: z.string(),
  status: CiStatus,
  url: z.string().nullable(),
  allowFailure: z.boolean(),
});
export type PipelineJob = z.infer<typeof PipelineJob>;

export const PipelineStage = z.object({ name: z.string(), status: CiStatus, jobs: z.array(PipelineJob) });

export const PipelineInfo = z.object({
  id: z.string(),
  status: CiStatus,
  url: z.string().nullable(),
  stages: z.array(PipelineStage),
});
export type PipelineInfo = z.infer<typeof PipelineInfo>;

export const MergeRequestInfo = z.object({
  state: z.enum(['open', 'merged', 'closed']),
  draft: z.boolean(),
  title: z.string(),
  url: z.string(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  hasConflicts: z.boolean(),
  /** Human-readable merge/review state from the forge (e.g. "Review required"). */
  mergeStatus: z.string().nullable(),
  /** Unresolved review threads waiting for the author; null when the forge did not say. */
  unresolvedThreads: z.number().int().nullable(),
  updatedAt: z.string().nullable(),
});
export type MergeRequestInfo = z.infer<typeof MergeRequestInfo>;

export const MergeRequestView = z.object({
  mr: MergeRequestInfo,
  pipeline: PipelineInfo.nullable(),
  /** Set when the pipeline could not be read even though the request could. */
  pipelineError: z.string().nullable(),
  fetchedAt: z.number(),
});
export type MergeRequestView = z.infer<typeof MergeRequestView>;

export const JobLog = z.object({ jobId: z.string(), tail: z.string(), truncated: z.boolean() });
export type JobLog = z.infer<typeof JobLog>;

// ---------- Needs Attention (ticket 016) ----------

export const ATTENTION_KINDS = ['failing_pipeline', 'review_comments', 'unpushed_commits', 'dirty_worktree', 'ambiguous_checkouts', 'stale_work_item'] as const;
export const AttentionKind = z.enum(ATTENTION_KINDS);
export type AttentionKind = z.infer<typeof AttentionKind>;

/** Where fixing the problem happens. The UI turns this into a route. */
export const AttentionTarget = z.discriminatedUnion('type', [
  z.object({ type: z.literal('link'), linkId: z.number().int(), workItemId: z.number().int(), tab: z.enum(['changes', 'commits', 'mr']) }),
  z.object({ type: z.literal('work-item'), workItemId: z.number().int() }),
  z.object({ type: z.literal('repositories') }),
]);
export type AttentionTarget = z.infer<typeof AttentionTarget>;

export const AttentionItem = z.object({
  id: z.string(),
  kind: AttentionKind,
  severity: z.enum(['high', 'medium', 'low']),
  /** Work Item key this belongs to, when it belongs to one. */
  workItemKey: z.string().nullable(),
  title: z.string(),
  detail: z.string(),
  target: AttentionTarget,
});
export type AttentionItem = z.infer<typeof AttentionItem>;

export const AttentionResponse = z.object({
  items: z.array(AttentionItem),
  /** Things that could not be checked (forge unreachable, unreadable root, ...). Never hides the rest. */
  warnings: z.array(z.string()),
  generatedAt: z.number(),
});
export type AttentionResponse = z.infer<typeof AttentionResponse>;

// ---------- Derived status (ticket 017) ----------

export const DerivedStatus = z.object({
  aggregate: z.object({
    links: z.number().int(),
    withMr: z.number().int(),
    open: z.number().int(),
    draft: z.number().int(),
    merged: z.number().int(),
    closed: z.number().int(),
    /** Merge Requests that could not be read right now. */
    unknown: z.number().int(),
    label: z.string(),
  }),
  /** A transition worth offering. Applying it is always the user's click; the server never does. */
  suggestion: z.object({ to: WorkItemStatus, reason: z.string() }).nullable(),
  warnings: z.array(z.string()),
});
export type DerivedStatus = z.infer<typeof DerivedStatus>;

// ---------- References ----------

export const Reference = z.object({
  id: z.number().int(),
  workItemId: z.number().int(),
  title: z.string(),
  url: z.string(),
  createdAt: z.number().int(),
});
export type Reference = z.infer<typeof Reference>;
export const ReferenceList = z.array(Reference);

export const CreateReferenceBody = z.object({
  title: z.string('Title is required').trim().min(1, 'Title is required').max(200, 'Title must be at most 200 characters'),
  url: z
    .string('URL is required')
    .trim()
    .min(1, 'URL is required')
    .max(2048, 'URL must be at most 2048 characters')
    .refine(
      (v) => {
        try {
          const p = new URL(v).protocol;
          return p === 'http:' || p === 'https:';
        } catch {
          return false;
        }
      },
      'URL must be a valid http or https address',
    ),
});

// ---------- Status Checklists ----------

export const CHECKLIST_ITEM_MAX = 200;
export const ChecklistTemplateBody = z.object({
  items: z.array(z.object({
    /** Present for an existing item (keeps its ticks across rename and reorder); absent for a new one. */
    id: z.string().min(1).optional(),
    text: z.string().trim().min(1, 'Item text is required').max(CHECKLIST_ITEM_MAX, `Item text must be at most ${CHECKLIST_ITEM_MAX} characters`),
  })).max(100),
});
export type ChecklistTemplateBody = z.infer<typeof ChecklistTemplateBody>;
export const TickBody = z.object({ ticked: z.boolean() });

export const ChecklistSection = z.object({
  status: WorkItemStatus,
  /** past and current Statuses are tickable; future ones are locked. */
  state: z.enum(['past', 'current', 'future']),
  items: z.array(z.object({ id: z.string(), text: z.string(), ticked: z.boolean() })),
  /** Acknowledged-skipped with at least one unticked item. */
  skipped: z.boolean(),
});
export type ChecklistSection = z.infer<typeof ChecklistSection>;
export const ChecklistSectionList = z.array(ChecklistSection);

export const WorkItemProgress = z.object({
  workItemId: z.number().int(),
  status: WorkItemStatus,
  segments: z.array(z.object({
    status: WorkItemStatus,
    state: z.enum(['past', 'current', 'future']),
    total: z.number().int(),
    ticked: z.number().int(),
    /** Open items of an acknowledged-skipped Status; 0 when not skipped. */
    skippedOpen: z.number().int(),
  })),
});
export type WorkItemProgress = z.infer<typeof WorkItemProgress>;
export const WorkItemProgressList = z.array(WorkItemProgress);

// ---------- Queues ----------

export const CreateQueueBody = z.object({
  name: z.string().trim().max(120).optional(),
  entries: z.string().max(100_000),
});
export type CreateQueueBody = z.infer<typeof CreateQueueBody>;

export const AddQueueItemBody = z.union([
  z.object({ workItemId: z.number().int().positive() }),
  z.object({ ticketKey: z.string().trim().min(1) }),
]);
export type AddQueueItemBody = z.infer<typeof AddQueueItemBody>;

export const QueueItemView = z.object({
  id: z.number().int(),
  key: z.string(),
  title: z.string(),
  status: z.string(),
  position: z.number().int(),
  deferred: z.boolean(),
  specifyNext: z.boolean(),
});
export type QueueItemView = z.infer<typeof QueueItemView>;

export const QueueView = z.object({
  id: z.number().int(),
  name: z.string(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  items: z.array(QueueItemView),
});
export type QueueView = z.infer<typeof QueueView>;
export const QueueList = z.array(QueueView);

export const CreateQueueResponse = z.object({
  queue: QueueView,
  rejected: z.array(z.object({ line: z.number().int(), text: z.string(), message: z.string() })),
});
export type CreateQueueResponse = z.infer<typeof CreateQueueResponse>;

// ---------- Sprint Review ----------

export const SprintView = z.object({
  id: z.number(),
  name: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
});
export type SprintView = z.infer<typeof SprintView>;

export const EndPlanItem = z.object({
  workItemId: z.number().int(),
  key: z.string(),
  title: z.string(),
  plan: ArchivePlan.nullable(),
  /** Why this item cannot be archived as things stand: plan problems, unpushed commits, an incomplete Done checklist. */
  problems: z.array(z.string()),
  /** True when the problems are only unpushed commits, which `allowUnpushed` overrides. */
  unpushedOnly: z.boolean(),
});
export type EndPlanItem = z.infer<typeof EndPlanItem>;

/** The one combined confirmation shown on End: every Done Work Item with its Archive plan problems. */
export const EndPlan = z.object({ items: z.array(EndPlanItem), planHash: z.string() });
export type EndPlan = z.infer<typeof EndPlan>;

export const EndSprintBody = z.object({
  confirm: z.literal(true),
  planHash: z.string().min(1),
  /** Done Work Items left unticked: they stay Done and are archived at the next End. */
  exclude: z.array(z.number().int()).default([]),
  allowUnpushed: z.boolean().default(false),
});
export type EndSprintBody = z.infer<typeof EndSprintBody>;

export const CurrentSprintResponse = z.object({
  enabled: z.boolean(),
  active: SprintView.nullable(),
  hasSprints: z.boolean(),
});
export type CurrentSprintResponse = z.infer<typeof CurrentSprintResponse>;

export const SprintMembersResponse = z.object({ workItemIds: z.array(z.number()) });
export type SprintMembersResponse = z.infer<typeof SprintMembersResponse>;

export const StartSprintBody = z.object({ name: z.string().trim().max(120).optional() });

// ---------- Sprint Work Item detail (PRD #97) ----------

export const DetailMergeRequest = z.object({
  linkId: z.number().int(),
  forge: Forge,
  number: z.number().int(),
  url: z.string(),
  /** Null when the Forge could not be reached: the stored reference is shown alone (ADR 0003). */
  state: z.enum(['open', 'merged', 'closed']).nullable(),
});
export type DetailMergeRequest = z.infer<typeof DetailMergeRequest>;

export const WorkItemDescription = z.discriminatedUnion('state', [
  z.object({ state: z.literal('generated'), text: z.string(), truncated: z.boolean(), generatedAt: z.number() }),
  z.object({ state: z.literal('not_generated') }),
]);
export type WorkItemDescription = z.infer<typeof WorkItemDescription>;

/** Result of generating: an unreachable model is a quiet note, never an error. */
export const GenerateDescriptionResult = z.union([
  WorkItemDescription,
  z.object({ state: z.literal('unavailable'), message: z.string() }),
]);
export type GenerateDescriptionResult = z.infer<typeof GenerateDescriptionResult>;

export const DashboardItem = z.object({
  id: z.number(),
  key: z.string(),
  title: z.string(),
  status: WorkItemStatus,
  /** Added to the Sprint by hand. */
  explicit: z.boolean(),
  /** Only on Snapshot items: the description and Merge Requests as frozen at End. */
  frozen: z.object({ description: WorkItemDescription, mergeRequests: z.array(DetailMergeRequest) }).optional(),
});
export type DashboardItem = z.infer<typeof DashboardItem>;

export const DashboardView = z.object({
  sprint: SprintView,
  /** Work Items that moved to Done during the Sprint. */
  done: z.array(DashboardItem),
  /** The remaining members by current Status, in demo order. */
  groups: z.array(z.object({ status: WorkItemStatus, items: z.array(DashboardItem) })),
});
export type DashboardView = z.infer<typeof DashboardView>;

export const WorkItemDetail = z.object({
  description: WorkItemDescription,
  references: ReferenceList,
  mergeRequests: z.array(DetailMergeRequest),
});
export type WorkItemDetail = z.infer<typeof WorkItemDetail>;

/** One entry of the Dashboard dropdown: the live Current Sprint or a stored Snapshot. */
export const DashboardOption = z.object({
  kind: z.enum(['current', 'snapshot']),
  /** The Sprint id. */
  id: z.number(),
  name: z.string(),
});
export type DashboardOption = z.infer<typeof DashboardOption>;

export const DashboardResponse = z.object({
  /** Current Sprint (only while active) first, then Snapshots newest first. */
  options: z.array(DashboardOption),
  selected: DashboardOption.nullable(),
  view: DashboardView.nullable(),
});
export type DashboardResponse = z.infer<typeof DashboardResponse>;

// ---------- Daily Agenda ----------

export const StoredAgenda = z.object({
  text: z.string(),
  generatedAt: z.number(),
  windowStart: z.number(),
  model: z.string(),
});
export type StoredAgenda = z.infer<typeof StoredAgenda>;

export const AgendaResponse = z.object({ enabled: z.literal(true), agenda: StoredAgenda.nullable(), notGenerated: z.array(z.string()) });
export type AgendaResponse = z.infer<typeof AgendaResponse>;

export const GenerateAgendaBody = z.object({ model: z.string().min(1).optional() });

export const GenerateAgendaResult = z.union([
  z.object({ state: z.literal('started'), total: z.number() }),
  z.object({ state: z.literal('nothing_changed') }),
]);
export type GenerateAgendaResult = z.infer<typeof GenerateAgendaResult>;

/** Outcome of the last finished run; `id` is unique per run so clients toast each run once. */
export const FinishedAgenda = z.object({ id: z.string(), ok: z.boolean(), error: z.string().optional() });
export type FinishedAgenda = z.infer<typeof FinishedAgenda>;

/** Progress of the in-memory generation run; `error` is set when the last run failed as a whole. */
export const AgendaStatus = z.object({
  running: z.boolean(),
  completed: z.number(),
  total: z.number(),
  error: z.string().nullable(),
  finished: FinishedAgenda.nullable().optional(),
});
export type AgendaStatus = z.infer<typeof AgendaStatus>;
