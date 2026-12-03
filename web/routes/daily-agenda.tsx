import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import { AgendaResponse, AgendaStatus, GenerateAgendaResult, SettingsResponse } from '@shared/schemas';
import { windowLabel } from '@shared/dailyAgenda';
import { pickerOptions } from '@shared/ollamaModels';
import { z } from 'zod';
import { apiGet, apiSend } from '@/lib/api';
import { Button } from '@/components/ui/button';

const ModelList = z.object({ models: z.array(z.string()) });

export function DailyAgendaPage() {
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const enabled = settings.data?.dailyAgendaEnabled === true;
  const models = useQuery({ queryKey: ['ollama-models', 'saved-host'], queryFn: () => apiGet('/api/ollama/models', ModelList), enabled, retry: false });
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
    mutationFn: (model: string) => apiSend('POST', '/api/daily-agenda/generate', { model }, GenerateAgendaResult),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['daily-agenda-status'] }),
  });

  if (settings.isPending) return <p role="status" className="text-muted-foreground">Loading…</p>;
  if (!enabled) return <Navigate to="/" replace />;

  const defaultModel = settings.data?.ollamaModel ?? '';
  const model = picked ?? defaultModel;
  const options = pickerOptions(models.data?.models ?? [], defaultModel);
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
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="agenda-model">Model</label>
        <select id="agenda-model" className="rounded border bg-background px-2 py-1" value={model} onChange={(e) => setPicked(e.target.value)}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="text-muted-foreground">Applies to this page only. <Link to="/settings" className="underline">Install models in Settings</Link>.</span>
      </div>
      {models.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not list models: {models.error.message}{' '}
          <Button type="button" variant="outline" onClick={() => void models.refetch()}>Retry</Button>
        </p>
      )}
      <Button type="button" onClick={() => generate.mutate(model)} disabled={generate.isPending || running}>
        {running ? 'Generating…' : 'Generate Daily Agenda'}
      </Button>
      {running && run && (
        <p role="status" className="text-sm text-muted-foreground">{run.completed} of {run.total}</p>
      )}
      {!running && run?.error && (
        <p role="alert" className="text-sm text-destructive">
          {run.error}{' '}
          <Button type="button" variant="outline" onClick={() => generate.mutate(model)}>Retry</Button>
        </p>
      )}
      {generate.isError && (
        <p role="alert" className="text-sm text-destructive">
          {generate.error.message}{' '}
          <Button type="button" variant="outline" onClick={() => generate.mutate(model)}>Retry</Button>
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
