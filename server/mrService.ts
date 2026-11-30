import { eq } from 'drizzle-orm';
import { JobLog, MergeRequestView } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { links } from './db/schema.ts';
import { ForgeCliError } from './forge.ts';
import { isDirectory } from './launch.ts';
import { parseMrRef, WorktreeError } from './worktrees.ts';

/**
 * Reads Merge Request and Pipeline state through the forge CLIs, with a short in-memory TTL
 * cache and shared in-flight requests. Nothing is persisted: the forge is the source of truth.
 */
export class MrViewService {
  private cache = new Map<number, { at: number; view: MergeRequestView }>();
  private inflight = new Map<number, Promise<MergeRequestView>>();

  constructor(
    private readonly ctx: AppContext,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  private async target(linkId: number) {
    const row = this.ctx.db.db.select().from(links).where(eq(links.id, linkId)).get();
    if (!row) throw new WorktreeError('not_found', 'Link not found', 404);
    const mr = parseMrRef(row.mrRef);
    if (!mr) throw new WorktreeError('no_merge_request', 'No Merge Request has been opened for this branch yet.', 404);
    if (!isDirectory(row.repoPath)) throw new WorktreeError('repo_missing', 'The Repository folder no longer exists.', 409);
    const adapter = mr.forge === 'gitlab' ? this.ctx.glab : this.ctx.gh;
    if ((await adapter.version()) === null) throw new WorktreeError('forge_cli_missing', `\`${adapter.cli}\` is not installed. See Setup.`, 503);
    return { row, mr, adapter };
  }

  clear(): void {
    this.cache.clear();
  }

  private static wrap(e: unknown): unknown {
    return e instanceof ForgeCliError ? new WorktreeError('forge_failed', e.message, 502) : e;
  }

  async view(linkId: number, force = false): Promise<MergeRequestView> {
    const hit = this.cache.get(linkId);
    if (!force && hit && this.now() - hit.at < this.ttlMs) return hit.view;
    const running = this.inflight.get(linkId);
    if (running) return running;
    const p = (async () => {
      const { row, mr, adapter } = await this.target(linkId);
      try {
        const snap = await adapter.readMergeRequest(row.repoPath, mr.number);
        const view = MergeRequestView.parse({ ...snap, fetchedAt: this.now() });
        this.cache.set(linkId, { at: this.now(), view });
        return view;
      } catch (e) {
        throw MrViewService.wrap(e);
      }
    })().finally(() => this.inflight.delete(linkId));
    this.inflight.set(linkId, p);
    return p;
  }

  async jobLog(linkId: number, jobId: string): Promise<JobLog> {
    const { row, adapter } = await this.target(linkId);
    try {
      return JobLog.parse({ jobId, ...(await adapter.readJobLog(row.repoPath, jobId)) });
    } catch (e) {
      throw MrViewService.wrap(e);
    }
  }
}
