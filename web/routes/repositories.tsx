import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ScanResult, type Forge } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const forgeLabel: Record<Forge, string> = { gitlab: 'GitLab', github: 'GitHub', unknown: 'Unknown' };

export function RepositoriesPage() {
  const qc = useQueryClient();
  const { data, error, isPending, isFetching } = useQuery({
    queryKey: ['repositories'],
    queryFn: () => apiGet('/api/repositories', ScanResult),
    staleTime: 30_000,
  });
  const rescan = () =>
    qc.fetchQuery({ queryKey: ['repositories'], queryFn: () => apiGet('/api/repositories?refresh=1', ScanResult), staleTime: 0 });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Repositories</h1>
          {data && (
            <p className="text-sm text-muted-foreground">
              {data.repositories.length} in <code>{data.projectsRoot}</code>
              {data.cached ? ' (cached)' : ''}
            </p>
          )}
        </div>
        <Button variant="outline" disabled={isFetching} onClick={() => void rescan()}>
          {isFetching ? 'Scanning…' : 'Rescan'}
        </Button>
      </div>
      {isPending && <p>Scanning…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error.message} <Link to="/settings" className="underline">Check the Projects Root in Settings</Link>
        </p>
      )}
      {data?.repositories.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">
          No git repositories found directly under the Projects Root.
        </p>
      )}
      {data && data.repositories.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2">Repository</th>
                <th scope="col" className="px-3 py-2">Branch</th>
                <th scope="col" className="px-3 py-2">Forge</th>
                <th scope="col" className="px-3 py-2 text-right">Worktrees</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.repositories.map((r) => (
                <tr key={r.path}>
                  <td className="px-3 py-2">
                    <div className="font-medium">{r.name}</div>
                    {r.error && <div className="text-xs text-destructive">{r.error}</div>}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{r.branch ?? '—'}</td>
                  <td className="px-3 py-2">
                    <Badge variant={r.forge === 'unknown' ? 'outline' : 'default'} title={r.remoteHost ?? 'No origin remote'}>
                      {forgeLabel[r.forge]}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.worktreeCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
