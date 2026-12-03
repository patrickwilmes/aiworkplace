import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { AgendaResponse, AgendaStatus, GenerateAgendaResult, SettingsResponse } from '@shared/schemas';
import { windowLabel } from '@shared/dailyAgenda';
import { apiGet, apiSend } from '@/lib/api';
import { Button } from '@/components/ui/button';

export function DailyAgendaPage() {
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const enabled = settings.data?.dailyAgendaEnabled === true;
  const stored = useQuery({ queryKey: ['daily-agenda'], queryFn: () => apiGet('/api/daily-agenda', AgendaResponse), enabled });
  const progress = useQuery({
    queryKey: ['daily-agenda-status'],
    queryFn: () => apiGet('/api/daily-agenda/status', AgendaStatus),
    enabled,
    refetchInterval: (q) => (q.state.data?.running ? 1000 : false),
  });
  const run = progress.data;
  const running = run?.running === true;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) qc.invalidateQueries({ queryKey: ['daily-agenda'] });
    wasRunning.current = running;
  }, [running, qc]);
  const retryItem = useMutation({
    mutationFn: (key: string) => apiSend('POST', `/api/daily-agenda/items/${encodeURIComponent(key)}/retry`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: ['daily-agenda'] }),
  });
  const generate = useMutation({
    mutationFn: () => apiSend('POST', '/api/daily-agenda/generate', {}, GenerateAgendaResult),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['daily-agenda-status'] }),
  });

  if (settings.isPending) return <p role="status" className="text-muted-foreground">Loading…</p>;
  if (!enabled) return <Navigate to="/" replace />;

  const agenda = stored.data?.agenda ?? null;
  const copy = async () => {
    if (!agenda) return;
    await navigator.clipboard.writeText(agenda.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">Daily Agenda</h1>
      <Button type="button" onClick={() => generate.mutate()} disabled={generate.isPending || running}>
        {running ? 'Generating…' : 'Generate Daily Agenda'}
      </Button>
      {running && run && (
        <p role="status" className="text-sm text-muted-foreground">{run.completed} of {run.total}</p>
      )}
      {!running && run?.error && (
        <p role="alert" className="text-sm text-destructive">
          {run.error}{' '}
          <Button type="button" variant="outline" onClick={() => generate.mutate()}>Retry</Button>
        </p>
      )}
      {generate.isError && (
        <p role="alert" className="text-sm text-destructive">
          {generate.error.message}{' '}
          <Button type="button" variant="outline" onClick={() => generate.mutate()}>Retry</Button>
        </p>
      )}
      {retryItem.isError && <p role="alert" className="text-sm text-destructive">{retryItem.error.message}</p>}
      {generate.data?.state === 'nothing_changed' && (
        <p role="status" className="text-sm text-muted-foreground">Nothing changed in the last 24 hours.</p>
      )}
      {agenda && (
        <section className="space-y-2" aria-label="Daily Agenda">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span>{windowLabel(agenda.windowStart)}</span>
            <span>Generated {new Date(agenda.generatedAt).toLocaleString()} with {agenda.model}</span>
            <Button type="button" variant="outline" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
          </div>
          {(stored.data?.notGenerated ?? []).map((key) => (
            <p key={key} className="flex items-center gap-2 text-sm text-destructive">
              {key} was not generated.
              <Button type="button" variant="outline" disabled={retryItem.isPending} onClick={() => retryItem.mutate(key)}>Retry {key}</Button>
            </p>
          ))}
          <pre className="whitespace-pre-wrap rounded border p-3 text-sm font-sans">{agenda.text}</pre>
        </section>
      )}
    </div>
  );
}
