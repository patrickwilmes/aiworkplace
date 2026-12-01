import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DerivedStatus, WorkItem } from '@shared/schemas';
import { apiGet, changeStatus } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const dismissKey = (id: number, to: string) => `derived-dismissed:${id}:${to}`;

/**
 * The aggregate over the Work Item's Links, plus a suggested status change. The suggestion is only
 * ever applied by the click below (an ordinary manual status change); nothing happens silently.
 */
export function DerivedStatusBar({ item }: { item: WorkItem }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const derived = useQuery({
    queryKey: ['work-items', String(item.id), 'derived'],
    queryFn: () => apiGet(`/api/work-items/${item.id}/derived`, DerivedStatus),
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    enabled: item.status !== 'Archived',
  });
  const apply = useMutation({
    mutationFn: (to: string) => changeStatus(`/api/work-items/${item.id}`, { status: to }, WorkItem),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setError(e.message),
  });

  if (item.status === 'Archived' || !derived.data) return null;
  const { aggregate, suggestion, warnings } = derived.data;
  const dismissed = suggestion ? localStorage.getItem(dismissKey(item.id, suggestion.to)) === '1' : false;

  return (
    <section aria-label="Status from worktrees" className="space-y-2">
      {aggregate.links > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Merge Requests:</span>
          <Badge variant={aggregate.merged === aggregate.links ? 'success' : 'outline'}>{aggregate.label}</Badge>
        </p>
      )}
      {suggestion && !dismissed && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-primary/40 bg-muted/50 px-3 py-2 text-sm">
          <span className="flex-1">
            <span className="font-medium">Suggestion: mark as {suggestion.to}.</span> {suggestion.reason}
          </span>
          <Button disabled={apply.isPending} onClick={() => apply.mutate(suggestion.to)}>Mark as {suggestion.to}</Button>
          <Button variant="ghost" onClick={() => { localStorage.setItem(dismissKey(item.id, suggestion.to), '1'); bump((n) => n + 1); }}>Not now</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {warnings.length > 0 && <p className="text-xs text-muted-foreground">{warnings.join(' ')}</p>}
    </section>
  );
}
