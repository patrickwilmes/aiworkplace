import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AttentionResponse, SettingsResponse, type AttentionItem } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const border = { high: 'border-l-destructive', medium: 'border-l-amber-500', low: 'border-l-border' } as const;
const rowClass = 'block rounded-[var(--radius)] border border-border border-l-4 px-3 py-2 hover:bg-muted';

/** Wraps an item in a link to the place where it is fixed. */
function ItemLink({ item, children }: { item: AttentionItem; children: ReactNode }) {
  const t = item.target;
  const cls = cn(rowClass, border[item.severity]);
  const nav = { 'data-nav-item': true } as const;
  if (t.type === 'link') {
    return <Link to="/links/$id" params={{ id: String(t.linkId) }} search={{ tab: t.tab }} className={cls} {...nav}>{children}</Link>;
  }
  if (t.type === 'work-item') return <Link to="/work-items/$id" params={{ id: String(t.workItemId) }} className={cls} {...nav}>{children}</Link>;
  return <Link to="/repositories" className={cls} {...nav}>{children}</Link>;
}

export function AttentionStrip() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const { data, error, isPending } = useQuery({
    queryKey: ['attention'],
    queryFn: () => apiGet('/api/attention', AttentionResponse),
    refetchInterval: (settings.data?.pollIntervalMinutes ?? 5) * 60_000, // visible tabs only
    refetchOnWindowFocus: true,
  });

  return (
    <section aria-label="Needs attention" className="space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        Needs attention {data && data.items.length > 0 && <Badge variant="destructive">{data.items.length}</Badge>}
      </h2>
      {isPending && <p className="text-sm text-muted-foreground">Checking…</p>}
      {error && <p role="alert" className="text-sm text-destructive">Could not compute: {error.message}</p>}
      {data && data.items.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">All clear. Nothing needs you right now.</p>
      )}
      {data && data.items.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {data.items.map((i) => (
            <li key={i.id}>
              <ItemLink item={i}>
                <span className="block text-sm font-medium">{i.title}</span>
                <span className="block text-xs text-muted-foreground">{i.detail}</span>
              </ItemLink>
            </li>
          ))}
        </ul>
      )}
      {data && data.warnings.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Some checks could not run ({data.warnings.length})</summary>
          <ul className="ml-4 list-disc">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
