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
  const plan = useQuery({
    queryKey: ['links', String(link.id), 'delete-worktree-plan'],
    queryFn: () => apiGet(`/api/links/${link.id}/delete-worktree-plan`, DeleteWorktreePlan),
    gcTime: 0,
    staleTime: 0,
  });
  const run = useMutation({
    mutationFn: (planHash: string) => apiSend('POST', `/api/links/${link.id}/delete-worktree`, { planHash }),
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
      <ol className="ml-5 list-decimal space-y-0.5 text-sm">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <ul className="ml-5 list-disc text-sm text-muted-foreground">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      {p.blockers.map((b) => <p key={b} role="alert" className="text-sm font-medium text-destructive">Cannot delete: {b}</p>)}
      {error && <p role="alert" className="whitespace-pre-wrap rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button variant="destructive" disabled={p.blockers.length > 0 || run.isPending} onClick={() => run.mutate(p.planHash)}>
          {run.isPending ? 'Deleting…' : 'Delete worktree'}
        </Button>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  );
}
