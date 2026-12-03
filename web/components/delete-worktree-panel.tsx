import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DeleteWorktreePlan, type Link } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/** Confirmation for deleting one Worktree: shows the plan before anything is removed. */
export function DeleteWorktreePanel({ link, onClose }: { link: Link; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  const plan = useQuery({
    queryKey: ['links', String(link.id), 'delete-worktree-plan'],
    queryFn: () => apiGet(`/api/links/${link.id}/delete-worktree-plan`, DeleteWorktreePlan),
    gcTime: 0,
    staleTime: 0,
  });
  const run = useMutation({
    mutationFn: (planHash: string) => apiSend('POST', `/api/links/${link.id}/delete-worktree`, { planHash, allowDirty: ack }),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
    onError: (e) => { setError(e.message); void plan.refetch(); },
  });

  if (plan.isPending) return <p>Preparing the plan…</p>;
  if (plan.error) return <p role="alert" className="text-destructive">{plan.error.message}</p>;
  const p = plan.data;

  return (
    <section aria-label="Delete worktree confirmation" className="space-y-3 rounded-[var(--radius)] border-2 border-destructive p-4">
      <h2 className="text-lg font-semibold">Delete worktree for {p.repoName} / {p.branch}?</h2>
      <p className="break-all font-mono text-xs">{p.worktreePath}</p>
      <div className="flex flex-wrap gap-2">
        {p.dirtyCount > 0 && <Badge variant="destructive">{p.dirtyCount} uncommitted</Badge>}
        {p.unpushedCount > 0 && <Badge variant="outline">{p.unpushedCount} unpushed (kept on the local branch)</Badge>}
      </div>
      {p.dirtyFiles.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Uncommitted changes that will be lost:</p>
          <ul className="ml-5 list-disc font-mono text-xs">{p.dirtyFiles.map((f) => <li key={f.path}>{f.path}</li>)}</ul>
        </div>
      )}
      {p.unpushedCommits.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Unpushed commits (kept on the local branch):</p>
          <ul className="ml-5 list-disc font-mono text-xs">{p.unpushedCommits.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
      )}
      {p.ignoredEntries.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Git-ignored files that will be deleted:</p>
          <ul className="ml-5 list-disc font-mono text-xs">{p.ignoredEntries.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>
      )}
      <ol className="ml-5 list-decimal space-y-0.5 text-sm">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <ul className="ml-5 list-disc text-sm text-muted-foreground">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      {p.blockers.map((b) => <p key={b} role="alert" className="text-sm font-medium text-destructive">Cannot delete: {b}</p>)}
      {error && <p role="alert" className="whitespace-pre-wrap rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">{error}</p>}
      {p.needsDirtyOverride && (
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          Delete anyway: I understand the uncommitted changes will be lost
        </label>
      )}
      <div className="flex gap-2">
        <Button variant="destructive" disabled={p.blockers.length > 0 || (p.needsDirtyOverride && !ack) || run.isPending} onClick={() => run.mutate(p.planHash)}>
          {run.isPending ? 'Deleting…' : 'Delete worktree'}
        </Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  );
}
