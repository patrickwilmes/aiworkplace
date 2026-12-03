import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchivePlan, ArchiveRecord, SettingsResponse, type WorkItem } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/** The confirmation screen: everything that will happen, before anything does. */
function ConfirmScreen({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const qc = useQueryClient();
  const [allowUnpushed, setAllowUnpushed] = useState(false);
  const [deleteBranches, setDeleteBranches] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = useQuery({
    queryKey: ['work-items', String(item.id), 'archive-plan'],
    queryFn: () => apiGet(`/api/work-items/${item.id}/archive-plan`, ArchivePlan),
    gcTime: 0,
    staleTime: 0,
  });
  const run = useMutation({
    mutationFn: (planHash: string) =>
      apiSend('POST', `/api/work-items/${item.id}/archive`, { confirm: true, planHash, allowUnpushed, deleteBranches }, ArchiveRecord),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
    onError: (e) => { setError(e.message); void plan.refetch(); },
  });

  if (plan.isPending) return <p>Preparing the plan…</p>;
  if (plan.error) return <p role="alert" className="text-destructive">{plan.error.message}</p>;
  const p = plan.data;
  const hardProblems = p.links.some((l) => l.problems.length > 0);
  const canRun = !hardProblems && (!p.needsUnpushedOverride || allowUnpushed);

  return (
    <section aria-label="Archive confirmation" className="space-y-4 rounded-[var(--radius)] border-2 border-destructive p-4">
      <h2 className="text-lg font-semibold">Archive {p.workItemKey}?</h2>
      <p className="text-sm">Review exactly what will happen. Nothing is removed until the saved files are written and verified.</p>
      <p className="text-sm">Saved to: <code className="break-all">{p.archiveDir}</code></p>

      {p.links.length === 0 && <p className="text-sm text-muted-foreground">This Work Item has no worktrees. It will simply be marked Archived.</p>}
      {p.links.map((l) => (
        <div key={l.linkId} className="space-y-2 rounded-[var(--radius)] border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{l.repoName}</span><code className="text-xs">{l.branch}</code>
            {l.kind === 'nothing_to_do' && <Badge variant="outline">nothing to do</Badge>}
            {l.dirtyCount > 0 && <Badge variant="destructive">{l.dirtyCount} uncommitted</Badge>}
            {l.unpushedCount > 0 && <Badge variant="destructive">{l.unpushedCount} unpushed</Badge>}
          </div>
          <ol className="ml-5 list-decimal space-y-0.5 text-sm">{l.steps.map((s) => <li key={s}>{s}</li>)}</ol>
          {l.dirtyFiles.length > 0 && (
            <details className="text-sm"><summary className="cursor-pointer">Files saved in the patch ({l.dirtyCount})</summary>
              <ul className="ml-5 list-disc font-mono text-xs">{l.dirtyFiles.map((f) => <li key={f.path}>{f.code} {f.path}</li>)}</ul>
            </details>
          )}
          {l.unpushedCommits.length > 0 && (
            <details className="text-sm" open><summary className="cursor-pointer">Unpushed commits</summary>
              <ul className="ml-5 list-disc font-mono text-xs">{l.unpushedCommits.map((c) => <li key={c}>{c}</li>)}</ul>
            </details>
          )}
          {l.ignoredEntries.length > 0 && (
            <p className="text-sm text-destructive">
              Not saved, deleted with the worktree (ignored by git): <code>{l.ignoredEntries.join(', ')}</code>
            </p>
          )}
          {l.problems.map((x) => <p key={x} role="alert" className="text-sm font-medium text-destructive">Cannot archive: {x}</p>)}
        </div>
      ))}
      <ul className="ml-5 list-disc text-sm text-muted-foreground">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>

      {p.needsUnpushedOverride && (
        <label className="flex items-start gap-2 text-sm font-medium text-destructive">
          <input type="checkbox" className="mt-1" checked={allowUnpushed} onChange={(e) => setAllowUnpushed(e.target.checked)} />
          <span>Archive anyway. The unpushed commits will exist only in the saved bundle {deleteBranches ? 'and nowhere else (you are also deleting the local branch)' : 'and in the local branch'}.</span>
        </label>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={deleteBranches} onChange={(e) => setDeleteBranches(e.target.checked)} />
        <span>Also delete the local branches (remote branches are never deleted).</span>
      </label>

      {error && <p role="alert" className="whitespace-pre-wrap rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button variant="destructive" disabled={!canRun || run.isPending} onClick={() => run.mutate(p.planHash)}>
          {run.isPending ? 'Archiving…' : 'Archive and remove worktrees'}
        </Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  );
}

export function ArchiveSection({ item }: { item: WorkItem }) {
  const [open, setOpen] = useState(false);
  const archived = item.status === 'Archived';
  const record = useQuery({
    queryKey: ['work-items', String(item.id), 'archive'],
    queryFn: () => apiGet(`/api/work-items/${item.id}/archive`, ArchiveRecord),
    enabled: archived,
  });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  // While Sprint Review is on, ending a Sprint is the only way to archive.
  if (!archived && settings.data?.sprintReviewEnabled) return null;

  if (archived) {
    return (
      <section aria-label="Archive" className="space-y-2 rounded-[var(--radius)] border border-border bg-muted/40 p-3">
        <p className="text-sm font-medium">This Work Item is archived and read-only.</p>
        {record.data && (
          <>
            <p className="text-sm">Archived {new Date(record.data.archivedAt).toLocaleString()}. Files: <code className="break-all">{record.data.archiveDir}</code></p>
            <ul className="space-y-1 text-sm">
              {record.data.links.map((l) => (
                <li key={`${l.repoName}-${l.branch}`}>
                  <span className="font-medium">{l.repoName}</span> <code className="text-xs">{l.branch}</code>
                  {l.headSha && <> at <code className="text-xs">{l.headSha.slice(0, 8)}</code></>}
                  {l.patchBytes > 0 && <> · patch {l.patchBytes} bytes</>}
                  {l.hadUnpushed && <> · unpushed commits bundled</>}
                  {l.worktreeRemoved && <> · worktree removed</>}
                  {l.branchDeleted && <> · local branch deleted</>}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  }
  if (item.status !== 'Done') return null;
  if (open) return <ConfirmScreen item={item} onClose={() => setOpen(false)} />;
  return <Button variant="outline" onClick={() => setOpen(true)}>Archive…</Button>;
}
