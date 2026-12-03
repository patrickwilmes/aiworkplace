import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CurrentSprintResponse, DashboardItem, DashboardView, SprintView } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

function Section({ title, items }: { title: string; items: DashboardItem[] }) {
  return (
    <section aria-label={title} className="space-y-1">
      <h2 className="font-medium">{title}</h2>
      <ul className="space-y-1">
        {items.map((i) => (
          <li key={i.id} className="text-sm"><span className="font-mono">{i.key}</span> {i.title}</li>
        ))}
      </ul>
    </section>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString();

export function DashboardPage() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const current = useQuery({ queryKey: ['sprints', 'current'], queryFn: () => apiGet('/api/sprints/current', CurrentSprintResponse) });
  const live = useQuery({
    queryKey: ['work-items', 'sprint-dashboard'],
    queryFn: () => apiGet('/api/sprints/current/dashboard', DashboardView),
    enabled: !!current.data?.active,
  });
  const refresh = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['sprints'] });
    void qc.invalidateQueries({ queryKey: ['work-items', 'sprint-dashboard'] });
    void qc.invalidateQueries({ queryKey: ['settings'] });
  };
  const start = useMutation({
    mutationFn: (name: string) => apiSend('POST', '/api/sprints', name ? { name } : {}, SprintView),
    onSuccess: refresh,
    onError: (e) => setError(e.message),
  });
  const end = useMutation({
    mutationFn: () => apiSend('POST', '/api/sprints/current/end', undefined, SprintView),
    onSuccess: refresh,
    onError: (e) => setError(e.message),
  });

  if (current.isPending) return <p>Loading…</p>;
  if (current.isError) return <p role="alert" className="text-destructive">{current.error.message}</p>;
  const { active, hasSprints } = current.data;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 text-xl font-semibold">Dashboard</h1>
        {active && <Button variant="outline" onClick={() => end.mutate()} disabled={end.isPending}>End Sprint</Button>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {active ? (
        <p role="status">Current Sprint: <strong>{active.name}</strong> <span className="text-sm text-muted-foreground">(started {when(active.startedAt)})</span></p>
      ) : null}
      {active && live.data ? (
        <div className="space-y-4">
          {live.data.done.length > 0 && <Section title="Done" items={live.data.done} />}
          {live.data.groups.map((g) => <Section key={g.status} title={g.status} items={g.items} />)}
          {live.data.done.length === 0 && live.data.groups.length === 0 && (
            <p className="text-sm text-muted-foreground">Nothing has changed in this Sprint yet.</p>
          )}
        </div>
      ) : null}
      {active ? null : (
        <form
          aria-label="Start Sprint"
          className="grid max-w-md gap-3 rounded-[var(--radius)] border border-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start.mutate(String(new FormData(e.currentTarget).get('name') ?? '').trim());
          }}
        >
          {!hasSprints && (
            <p className="text-sm text-muted-foreground">
              Sprint Review lets you bracket a stretch of work into a Sprint and present what you accomplished. Start a Sprint to begin collecting work.
            </p>
          )}
          <Field label="Name (optional)" hint="Defaults to the date range.">
            <Input name="name" />
          </Field>
          <div><Button type="submit" disabled={start.isPending}>Start Sprint</Button></div>
        </form>
      )}
    </div>
  );
}
