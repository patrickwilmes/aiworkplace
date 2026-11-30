import { useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useSetup } from '@/lib/setup';
import { HealthPage } from './health';

export function SetupPage() {
  const qc = useQueryClient();
  const { data, error, isPending, isFetching } = useSetup();

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Setup</h1>
        <Button variant="outline" disabled={isFetching} onClick={() => void qc.invalidateQueries({ queryKey: ['setup'] })}>
          {isFetching ? 'Checking…' : 'Re-check'}
        </Button>
      </div>
      {isPending && <p>Checking tools…</p>}
      {error && <p role="alert" className="text-destructive">Could not run checks: {error.message}</p>}
      {data && (
        <>
          <section aria-label="Tools">
            <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Tools</h2>
            <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
              {data.tools.map((t) => (
                <li key={t.id} className="space-y-1 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <code className="text-sm font-semibold">{t.id}</code>
                    {!t.installed ? <Badge variant="destructive">not installed</Badge> : <Badge variant="success">installed</Badge>}
                    {t.installed && t.auth && (t.auth.ok ? <Badge variant="success">logged in</Badge> : <Badge variant="destructive">not logged in</Badge>)}
                    {t.version && <span className="text-xs text-muted-foreground">{t.version}</span>}
                    {t.supportedFrom && t.installed && (t.supported === false
                      ? <Badge variant="destructive" title={`Tested with ${t.id} ${t.supportedFrom} or newer`}>older than tested ({t.supportedFrom}+)</Badge>
                      : <span className="text-xs text-muted-foreground">supported: {t.supportedFrom}+</span>)}
                    {t.supportedFrom && !t.installed && <span className="text-xs text-muted-foreground">needs {t.supportedFrom}+</span>}
                  </div>
                  {t.auth && !t.auth.ok && <p className="text-xs text-muted-foreground">{t.auth.detail}</p>}
                  {t.fix && <p className="text-sm">{t.fix}</p>}
                </li>
              ))}
            </ul>
          </section>
          {data.jira.lastSync && !data.jira.lastSync.ok && (
            <p role="alert" className="rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">
              Jira: {data.jira.lastSync.message}
            </p>
          )}
          <section aria-label="Features">
            <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Features</h2>
            <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
              {data.features.map((f) => (
                <li key={f.feature} className="flex items-start gap-3 px-3 py-2">
                  <Badge variant={f.available ? 'success' : 'outline'}>{f.available ? 'available' : 'disabled'}</Badge>
                  <div>
                    <p className="text-sm font-medium">{f.feature}</p>
                    {f.reason && <p className="text-sm text-muted-foreground">{f.reason}</p>}
                    {f.feature === 'jira' && data.jira.lastSync?.ok && <p className="text-sm text-muted-foreground">Last sync: {data.jira.lastSync.message}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      <HealthPage embedded />
    </div>
  );
}
