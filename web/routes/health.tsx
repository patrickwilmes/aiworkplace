import { useQuery } from '@tanstack/react-query';
import { HealthResponse } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';

export function HealthPage({ embedded = false }: { embedded?: boolean }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['health'],
    queryFn: () => apiGet('/api/health', HealthResponse),
  });

  return (
    <div>
      {!embedded && <h1 className="text-2xl font-semibold">AI Workplace</h1>}
      <h2 className="text-sm font-semibold text-muted-foreground">Server</h2>
      <section className="mt-2 rounded-[var(--radius)] border border-border p-4" aria-label="Server health">
        {isPending && <p>Checking server…</p>}
        {error && <Badge variant="destructive">Server unreachable</Badge>}
        {data && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Status</dt>
            <dd><Badge variant="success">{data.status}</Badge></dd>
            <dt className="text-muted-foreground">Version</dt>
            <dd>{data.version}</dd>
            <dt className="text-muted-foreground">DB migrations</dt>
            <dd>{data.db.schemaVersion}</dd>
            <dt className="text-muted-foreground">Server time</dt>
            <dd>{data.time}</dd>
          </dl>
        )}
      </section>
    </div>
  );
}
