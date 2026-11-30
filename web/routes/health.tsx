import { useQuery } from '@tanstack/react-query';
import { HealthResponse } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';

export function HealthPage() {
  const { data, error, isPending } = useQuery({
    queryKey: ['health'],
    queryFn: () => apiGet('/api/health', HealthResponse),
  });

  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold">AI Workplace</h1>
      <p className="mt-1 text-sm text-muted-foreground">Walking skeleton: UI ⇄ server ⇄ SQLite.</p>
      <section className="mt-6 rounded-[var(--radius)] border border-border p-4" aria-label="Server health">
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
    </main>
  );
}
