import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { JobLog, MergeRequestView, SettingsResponse, type CiStatus, type PipelineJob } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const variant: Record<CiStatus, 'success' | 'destructive' | 'outline' | 'default'> = {
  success: 'success', failed: 'destructive', running: 'default', pending: 'outline', canceled: 'outline', skipped: 'outline', manual: 'outline', unknown: 'outline',
};
const icon: Record<CiStatus, string> = { success: '✓', failed: '✗', running: '●', pending: '○', canceled: '⊘', skipped: '–', manual: '▷', unknown: '?' };

export function StatusBadge({ status }: { status: CiStatus }) {
  return <Badge variant={variant[status]}><span aria-hidden="true" className="mr-1">{icon[status]}</span>{status}</Badge>;
}

function JobRow({ linkId, job }: { linkId: number; job: PipelineJob }) {
  const [open, setOpen] = useState(false);
  const log = useQuery({
    queryKey: ['links', linkId, 'job-log', job.id],
    queryFn: () => apiGet(`/api/links/${linkId}/jobs/${job.id}/log`, JobLog),
    enabled: open,
    staleTime: 60_000,
  });
  return (
    <li className="space-y-1 px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={job.status} />
        <span className="font-mono">{job.name}</span>
        {job.allowFailure && <span className="text-xs text-muted-foreground">(allowed to fail)</span>}
        <span className="flex-1" />
        {job.status === 'failed' && (
          <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide log' : 'Show log tail'}</Button>
        )}
        {job.url && <a href={job.url} target="_blank" rel="noreferrer" className="text-xs underline">Open job</a>}
      </div>
      {open && (
        <div>
          {log.isPending && <p className="text-xs">Loading log…</p>}
          {log.error && <p role="alert" className="text-xs text-destructive">{log.error.message}</p>}
          {log.data && (
            <>
              {log.data.truncated && <p className="text-xs text-muted-foreground">Showing the end of the log.</p>}
              <pre className="max-h-80 overflow-auto rounded-[var(--radius)] bg-muted p-2 font-mono text-xs">{log.data.tail || '(empty log)'}</pre>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** Pipeline stages and jobs with pass/fail marked; failed jobs expand to their log tail. */
export function PipelineDetail({ linkId, pipeline, pipelineError }: { linkId: number; pipeline: MergeRequestView['pipeline']; pipelineError: string | null }) {
  return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-muted-foreground">Pipeline</h3>
          {pipeline && <StatusBadge status={pipeline.status} />}
          {pipeline?.url && <a href={pipeline.url} target="_blank" rel="noreferrer" className="text-xs underline">Open</a>}
        </div>
        {pipelineError && <p role="alert" className="text-sm text-destructive">Pipeline unavailable: {pipelineError}</p>}
        {!pipeline && !pipelineError && <p className="text-sm text-muted-foreground">No pipeline has run for this request.</p>}
        {pipeline?.stages.map((st) => (
          <div key={st.name} className="rounded-[var(--radius)] border border-border">
            <div className="flex items-center gap-2 bg-muted px-3 py-1 text-sm font-medium">{st.name} <StatusBadge status={st.status} /></div>
            <ul className="divide-y divide-border">{st.jobs.map((j) => <JobRow key={j.id} linkId={linkId} job={j} />)}</ul>
          </div>
        ))}
      </div>
  );
}

/** Merge Request state, review threads waiting, and the read-only Pipeline. */
export function MergeRequestStatus({ linkId }: { linkId: number }) {
  const qc = useQueryClient();
  const key = ['links', linkId, 'mr-status'];
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const view = useQuery({
    queryKey: key,
    queryFn: () => apiGet(`/api/links/${linkId}/merge-request-status`, MergeRequestView),
    refetchInterval: (settings.data?.pollIntervalMinutes ?? 5) * 60_000, // visible tabs only
    refetchOnWindowFocus: true,
    retry: false,
  });
  const refresh = useMutation({
    mutationFn: () => apiGet(`/api/links/${linkId}/merge-request-status?refresh=1`, MergeRequestView),
    onSuccess: (d) => qc.setQueryData(key, d),
  });

  if (view.isPending) return <p className="text-sm">Loading status…</p>;
  if (view.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not read the request from the forge: {view.error.message}
        <Button variant="ghost" onClick={() => void view.refetch()}>Retry</Button>
      </p>
    );
  }
  const { mr, pipeline, pipelineError } = view.data;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={mr.state === 'merged' ? 'success' : mr.state === 'closed' ? 'destructive' : 'default'}>{mr.state}</Badge>
        {mr.draft && <Badge variant="outline">draft</Badge>}
        {mr.hasConflicts && <Badge variant="destructive">conflicts</Badge>}
        {mr.mergeStatus && <Badge variant="outline">{mr.mergeStatus}</Badge>}
        {mr.unresolvedThreads !== null && (
          mr.unresolvedThreads > 0
            ? <Badge variant="destructive">{mr.unresolvedThreads} unresolved comment thread{mr.unresolvedThreads === 1 ? '' : 's'}</Badge>
            : <Badge variant="outline">no unresolved threads</Badge>
        )}
        <span className="flex-1" />
        <Button variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? 'Refreshing…' : 'Refresh'}</Button>
        <a href={mr.url} target="_blank" rel="noreferrer" className="text-sm underline">Open</a>
      </div>
      <p className="text-sm">{mr.title} <span className="text-muted-foreground">· <code>{mr.sourceBranch}</code> → <code>{mr.targetBranch}</code></span></p>

      <PipelineDetail linkId={linkId} pipeline={pipeline} pipelineError={pipelineError} />
    </div>
  );
}
