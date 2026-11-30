import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';
import { Link } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { ChangesPanel } from '@/components/changes-panel';
import { MergeRequestPanel } from '@/components/merge-request-panel';
import { CommitsPanel } from '@/components/commits-panel';

export type Tab = 'changes' | 'commits' | 'mr';
export const TABS: readonly Tab[] = ['changes', 'commits', 'mr'];

export function WorktreePage({ id, initialTab }: { id: number; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'changes');
  const { data, error, isPending } = useQuery({
    queryKey: ['links', id],
    queryFn: () => apiGet(`/api/links/${id}`, Link),
  });
  if (isPending) return <p>Loading…</p>;
  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;

  return (
    <div className="space-y-5">
      <RouterLink to="/work-items/$id" params={{ id: String(data.workItemId) }} className="text-sm text-muted-foreground underline">← Work Item</RouterLink>
      <header>
        <h1 className="text-2xl font-semibold">{data.repoName} <code className="text-lg font-normal">{data.liveBranch ?? data.branch}</code></h1>
        {data.worktreePath && <p className="break-all font-mono text-xs text-muted-foreground">{data.worktreePath}</p>}
      </header>
      {data.state === 'dangling' ? (
        <p role="alert" className="rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">
          This worktree is no longer available ({data.reason?.replace(/_/g, ' ')}).
        </p>
      ) : (
        <>
          <div role="tablist" className="flex gap-1 border-b border-border">
            {(['changes', 'commits', 'mr'] as const).map((t) => (
              <Button key={t} role="tab" aria-selected={tab === t} variant={tab === t ? 'default' : 'ghost'} onClick={() => setTab(t)}>
                {t === 'changes' ? 'Changes' : t === 'commits' ? 'Commits' : 'Push & MR'}
              </Button>
            ))}
          </div>
          {tab === 'changes' && <ChangesPanel linkId={id} />}
          {tab === 'commits' && <CommitsPanel linkId={id} />}
          {tab === 'mr' && <MergeRequestPanel linkId={id} />}
        </>
      )}
    </div>
  );
}
