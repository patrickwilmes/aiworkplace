import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CreateWorkItemBody, effectiveStatuses, SettingsResponse, WorkItem, WorkItemList, WorkItemProgressList, type WorkItemProgress, type WorkItemStatus } from '@shared/schemas';
import { apiGet, apiSend, changeStatus } from '@/lib/api';
import { confirmDialog } from '@/lib/confirm';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { AttentionStrip } from '@/components/attention-strip';
import { DerivedStatusBar } from '@/components/derived-status';
import { ArchiveSection } from '@/components/archive-panel';
import { JiraTicketAction } from '@/components/create-ticket';
import { Links } from '@/components/links';
import { Notes, References, SpecPath, SprintMembership, StatusChecklists, Todos } from '@/components/work-item-extras';

function ago(ts: number) {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 60 / 24)}d ago`;
}

/** Lifecycle Statuses as currently enabled in Settings (Archived last). */
function useStatuses(): WorkItemStatus[] {
  const { data } = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  return effectiveStatuses(data?.awaitingDeployEnabled ?? false);
}

function NewWorkItem() {
  const statuses = useStatuses();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: unknown) => apiSend('POST', '/api/work-items', body, WorkItem),
    onSuccess: () => {
      setOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['work-items'] });
    },
    onError: (e) => setError(e.message),
  });

  if (!open) return <Button data-shortcut-new onClick={() => setOpen(true)}>New Work Item</Button>;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const parsed = CreateWorkItemBody.safeParse({
      key: f.get('key'),
      title: f.get('title'),
      status: f.get('status'),
      jiraKey: f.get('jiraKey'),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid input');
    create.mutate(parsed.data);
  };

  return (
    <form onSubmit={submit} className="grid w-full gap-3 rounded-[var(--radius)] border border-border p-4 sm:grid-cols-2" aria-label="New Work Item">
      <Field label="Key" hint="Your own identifier, unique. Use the Jira key if there is one.">
        <Input name="key" autoFocus required placeholder="PROJ-123" />
      </Field>
      <Field label="Title">
        <Input name="title" required />
      </Field>
      <Field label="Status">
        <Select name="status" defaultValue="Inbox">
          {statuses.filter((s) => s !== 'Archived').map((s) => <option key={s}>{s}</option>)}
        </Select>
      </Field>
      <Field label="Jira key (optional)">
        <Input name="jiraKey" placeholder="PROJ-123" />
      </Field>
      {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={create.isPending}>Create</Button>
        <Button variant="ghost" onClick={() => { setOpen(false); setError(null); }}>Cancel</Button>
      </div>
    </form>
  );
}

function ProgressStrip({ progress }: { progress: WorkItemProgress | undefined }) {
  if (!progress) return null;
  const skipped = progress.segments.filter((s) => s.skippedOpen > 0);
  return (
    <div className="basis-full space-y-1" data-testid="progress-strip">
      <div className="flex gap-1" role="list" aria-label="Progress">
        {progress.segments.map((s) => (
          <div
            key={s.status}
            role="listitem"
            title={`${s.status}: ${s.total ? `${s.ticked}/${s.total}` : 'no checklist'}`}
            aria-current={s.state === 'current' ? 'step' : undefined}
            data-status={s.status}
            className={`relative flex-1 overflow-hidden rounded-sm bg-muted ${s.total ? 'h-2' : 'h-0.5 self-center'} ${s.state === 'current' ? 'ring-1 ring-primary' : ''}`}
          >
            {s.total > 0 && <div className="h-full bg-primary" style={{ width: `${(s.ticked / s.total) * 100}%` }} />}
          </div>
        ))}
      </div>
      {skipped.map((s) => (
        <p key={s.status} className="text-xs text-amber-600">Skipped: {s.status} ({s.skippedOpen} open)</p>
      ))}
    </div>
  );
}

export function WorkItemsPage() {
  const { data, error, isPending } = useQuery({
    queryKey: ['work-items'],
    queryFn: () => apiGet('/api/work-items', WorkItemList),
  });
  const { data: progress } = useQuery({
    queryKey: ['work-items', 'progress'],
    queryFn: () => apiGet('/api/work-items/progress', WorkItemProgressList),
  });
  const progressById = new Map(progress?.map((p) => [p.workItemId, p]));
  const statuses = useStatuses();
  const grouped = new Map<WorkItemStatus, WorkItem[]>(statuses.map((s) => [s, []]));
  data?.forEach((i) => grouped.get(i.status)?.push(i));

  return (
    <div className="space-y-6">
      <AttentionStrip />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Work Items</h1>
        <NewWorkItem />
      </div>
      {isPending && <p>Loading…</p>}
      {error && <p role="alert" className="text-destructive">Could not load Work Items: {error.message}</p>}
      {data?.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">
          No Work Items yet. Create one to start tracking an open loop; no Jira or repository needed.
        </p>
      )}
      {data && data.length > 0 && (
        <div className="space-y-5">
          {statuses.map((status) => {
            const items = grouped.get(status)!;
            if (!items.length) return null;
            return (
              <section key={status} aria-label={status}>
                <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-muted-foreground">
                  {status} <Badge variant="outline">{items.length}</Badge>
                </h2>
                <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
                  {items.map((i) => (
                    <li key={i.id}>
                      <Link to="/work-items/$id" params={{ id: String(i.id) }} data-nav-item className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 hover:bg-muted">
                        <span className="font-mono text-sm">{i.key}</span>
                        <span className="flex-1 truncate">{i.title}</span>
                        {i.jiraStatus && <Badge variant="outline" title="Jira status (read-only)">Jira: {i.jiraStatus}</Badge>}
                        <span className="text-xs text-muted-foreground">{ago(i.lastActivityAt)}</span>
                        <ProgressStrip progress={progressById.get(i.id)} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function WorkItemDetailPage({ id }: { id: string }) {
  const statuses = useStatuses();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { data, error: loadError, isPending } = useQuery({
    queryKey: ['work-items', id],
    queryFn: () => apiGet(`/api/work-items/${id}`, WorkItem),
  });
  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => changeStatus(`/api/work-items/${id}`, patch, WorkItem),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => apiSend('DELETE', `/api/work-items/${id}`, undefined),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['work-items'] }); void navigate({ to: '/' }); },
    onError: (e) => setError(e.message),
  });

  if (isPending) return <p>Loading…</p>;
  if (loadError || !data) return <p role="alert" className="text-destructive">{loadError?.message ?? 'Not found'}</p>;

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm text-muted-foreground underline">← All Work Items</Link>
      <header>
        <p className="font-mono text-sm text-muted-foreground">{data.key}</p>
        <h1 className="text-2xl font-semibold">{data.title}</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Created {new Date(data.createdAt).toLocaleString()} · last activity {ago(data.lastActivityAt)}
        </p>
      </header>
      <JiraTicketAction item={data} />
      <DerivedStatusBar item={data} />
      <ArchiveSection item={data} />
      {/* Remount on server change so uncontrolled inputs pick up new values. */}
      <form
        key={data.updatedAt}
        inert={data.status === 'Archived'}
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          save.mutate({ title: f.get('title'), status: f.get('status'), jiraKey: f.get('jiraKey') });
        }}
      >
        <Field label="Title"><Input name="title" defaultValue={data.title} required /></Field>
        <Field label="Status" hint="Changed by you only; suggestions arrive later.">
          <Select name="status" defaultValue={data.status}>
            {statuses.filter((s) => s !== 'Archived' || data.status === 'Archived').map((s) => <option key={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="Jira key" hint={data.jiraStatus ? `Jira status: ${data.jiraStatus} (read-only, from the last sync)` : undefined}>
          <Input name="jiraKey" defaultValue={data.jiraKey ?? ''} />
        </Field>
        {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
        <div className="flex gap-2 sm:col-span-2" hidden={data.status === 'Archived'}>
          <Button type="submit" disabled={save.isPending}>Save</Button>
          <Button
            variant="destructive"
            onClick={() => {
              void confirmDialog({ title: `Delete Work Item ${data.key}?`, message: 'This cannot be undone.', confirmLabel: 'Delete', destructive: true })
                .then((ok) => { if (ok) remove.mutate(); });
            }}
          >
            Delete
          </Button>
        </div>
      </form>
      {/* Archived items are read-only: the server refuses edits, and the controls are disabled here. */}
      <div inert={data.status === 'Archived'} className="space-y-6">
        <Links item={data} />
        <SpecPath item={data} />
        <StatusChecklists workItemId={data.id} />
        <Todos workItemId={data.id} />
        <Notes item={data} />
      </div>
      <SprintMembership item={data} />
      <References workItemId={data.id} />
    </div>
  );
}
