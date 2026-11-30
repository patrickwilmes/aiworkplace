import { eq } from 'drizzle-orm';
import type {
  AmbiguousCheckout, CheckoutDecision, Forge, ManagedConfig, ManageRepoBody, RepositoryInfo, ScanResult,
} from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { checkoutDecisions, managedRepos } from './db/schema.ts';
import type { ScanOutput } from './scanner.ts';

export function managedMap({ db }: Db): Map<string, ManagedConfig> {
  return new Map(
    db.select().from(managedRepos).all().map((r) => [
      r.path,
      { branchPrefix: r.branchPrefix, baseBranch: r.baseBranch, forgeOverride: r.forgeOverride as Forge | null },
    ]),
  );
}

export function getManagedRepo(d: Db, repoPath: string): ManagedConfig | null {
  return managedMap(d).get(repoPath) ?? null;
}

export function setManaged({ db }: Db, body: ManageRepoBody, now = Date.now()): void {
  const values = { branchPrefix: body.branchPrefix, baseBranch: body.baseBranch, forgeOverride: body.forgeOverride };
  db.insert(managedRepos)
    .values({ path: body.path, ...values, createdAt: now })
    .onConflictDoUpdate({ target: managedRepos.path, set: values })
    .run();
}

export function unmanage({ db }: Db, repoPath: string): boolean {
  return db.delete(managedRepos).where(eq(managedRepos.path, repoPath)).run().changes > 0;
}

export type DecisionRow = { decision: CheckoutDecision; worktreeOf: string | null };

export function decisionMap({ db }: Db): Map<string, DecisionRow> {
  return new Map(
    db.select().from(checkoutDecisions).all().map((r) => [
      r.path,
      { decision: r.decision as CheckoutDecision, worktreeOf: r.worktreeOf },
    ]),
  );
}

export function setDecision({ db }: Db, p: string, decision: CheckoutDecision, worktreeOf: string | null, now = Date.now()): void {
  const values = { decision, worktreeOf, decidedAt: now };
  db.insert(checkoutDecisions).values({ path: p, ...values }).onConflictDoUpdate({ target: checkoutDecisions.path, set: values }).run();
}

export function clearDecision({ db }: Db, p: string): boolean {
  return db.delete(checkoutDecisions).where(eq(checkoutDecisions.path, p)).run().changes > 0;
}

/** Paths the user resolved as "this is a Repository": the scanner must inspect them. */
export function promotedPaths(d: Db): string[] {
  return [...decisionMap(d)].filter(([, v]) => v.decision === 'repository').map(([p]) => p);
}

/** Overlays persisted state (Managed config, decisions) on a raw scan. Nothing here is guessed. */
export function compose(d: Db, scan: ScanOutput): ScanResult {
  const managed = managedMap(d);
  const decisions = decisionMap(d);
  const repositories: RepositoryInfo[] = scan.repositories.map((r) => {
    const m = managed.get(r.path) ?? null;
    return { ...r, managed: m, forge: m?.forgeOverride ?? r.forge };
  });
  const ambiguous: AmbiguousCheckout[] = scan.ambiguous.map((a) => ({ ...a, decision: decisions.get(a.path) ?? null }));
  return { projectsRoot: scan.projectsRoot, scannedAt: scan.scannedAt, cached: scan.cached, repositories, ambiguous };
}
