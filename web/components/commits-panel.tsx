import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CommitDetail, CommitLog } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { FileDiff } from '@/components/diff-view';

function Detail({ linkId, sha }: { linkId: number; sha: string }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['links', linkId, 'commits', sha],
    queryFn: () => apiGet(`/api/links/${linkId}/commits/${sha}`, CommitDetail),
    staleTime: Infinity, // a commit never changes
  });
  if (isPending) return <p className="p-3 text-sm">Loading…</p>;
  if (error) return <p role="alert" className="p-3 text-sm text-destructive">{error.message}</p>;
  return (
    <div className="space-y-3 p-3">
      {data.body && <pre className="whitespace-pre-wrap font-sans text-sm">{data.body}</pre>}
      {data.files.length === 0 && <p className="text-sm text-muted-foreground">This commit changes no files.</p>}
      {data.files.map((f) => <FileDiff key={f.path} file={f} defaultOpen={data.files.length <= 3} />)}
    </div>
  );
}

export function CommitsPanel({ linkId }: { linkId: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const { data, error, isPending } = useQuery({
    queryKey: ['links', linkId, 'commits'],
    queryFn: () => apiGet(`/api/links/${linkId}/commits`, CommitLog),
  });

  if (isPending) return <p>Loading commits…</p>;
  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;
  return (
    <section aria-label="Commits" className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {data.base ? <>Commits since <code>{data.base}</code></> : 'No base branch known; showing the latest commits'}
        {data.truncated && ' (older commits not shown)'}
      </p>
      {data.commits.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">No commits on this branch yet.</p>
      )}
      <ul className="divide-y divide-border rounded-[var(--radius)] border border-border empty:hidden">
        {data.commits.map((c) => (
          <li key={c.sha}>
            <button type="button" aria-expanded={open === c.sha} onClick={() => setOpen(open === c.sha ? null : c.sha)}
              className="flex w-full items-baseline gap-3 px-3 py-2 text-left hover:bg-muted">
              <code className="text-xs text-muted-foreground">{c.shortSha}</code>
              <span className="min-w-0 flex-1 truncate">{c.subject}</span>
              {c.unpushed && <Badge variant="destructive">unpushed</Badge>}
              <span className="text-xs text-muted-foreground">{c.author} · {new Date(c.date).toLocaleDateString()}</span>
            </button>
            {open === c.sha && <Detail linkId={linkId} sha={c.sha} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
