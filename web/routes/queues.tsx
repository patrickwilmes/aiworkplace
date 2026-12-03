import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CreateQueueResponse, InboxResponse, QueueList, QueueView, WorkItemList } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

type Rejected = CreateQueueResponse['rejected'];
type State = 'active' | 'finished';

const doneCount = (q: QueueView) => q.items.filter((i) => i.status === 'Done').length;
const today = () => new Date().toISOString().slice(0, 10);

function NewQueue({ onCreated }: { onCreated: (r: CreateQueueResponse) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: { name?: string; entries: string }) => apiSend('POST', '/api/queues', body, CreateQueueResponse),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['queues'] });
      void qc.invalidateQueries({ queryKey: ['work-items'] });
      onCreated(r);
    },
    onError: (e) => setError(e.message),
  });

  if (!open) return <Button onClick={() => setOpen(true)}>New Queue</Button>;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
    create.mutate({ name: name || undefined, entries });
  };

  return (
    <form onSubmit={submit} aria-label="New Queue" className="grid w-full gap-3 rounded-[var(--radius)] border border-border p-4">
      <Field label="Name (optional)">
        <Input name="name" placeholder={`Queue ${today()}`} />
      </Field>
      <Field label="Entries" hint="One per line: “key | title”. A line with only a title gets a generated Q-n key.">
        <textarea
          name="entries"
          rows={8}
          value={entries}
          onChange={(e) => setEntries(e.target.value)}
          placeholder={'PROJ-1 | First thing\nSecond thing'}
          className="w-full rounded-[var(--radius)] border border-border bg-background px-3 py-1.5 font-mono text-sm focus-visible:outline-2 focus-visible:outline-primary"
        />
      </Field>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={!entries.trim() || create.isPending}>Create Queue</Button>
        <Button variant="ghost" onClick={() => { setOpen(false); setError(null); }}>Cancel</Button>
      </div>
    </form>
  );
}

export function QueuesPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<State>('active');
  const queues = useQuery({
    queryKey: ['queues', state],
    queryFn: () => apiGet(`/api/queues?state=${state}`, QueueList),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 text-xl font-semibold">Queues</h1>
        <NewQueue onCreated={(r) => void navigate({ to: '/queues/$id', params: { id: String(r.queue.id) }, state: { rejected: r.rejected } as never })} />
      </div>
      <div role="tablist" aria-label="Queue state" className="flex gap-1">
        {(['active', 'finished'] as const).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={state === s}
            onClick={() => setState(s)}
            className={`rounded-[var(--radius)] px-3 py-1.5 text-sm hover:bg-muted ${state === s ? 'bg-muted font-medium' : ''}`}
          >
            {s === 'active' ? 'Active' : 'Finished'}
          </button>
        ))}
      </div>
      {queues.isError && <p role="alert" className="text-sm text-destructive">{queues.error.message}</p>}
      {queues.data?.length === 0 && <p className="text-muted-foreground">No {state} Queues.</p>}
      <ul className="divide-y divide-border rounded-[var(--radius)] border border-border empty:hidden">
        {queues.data?.map((q) => (
          <li key={q.id} className="flex flex-wrap items-baseline gap-3 px-3 py-2">
            <Link to="/queues/$id" params={{ id: String(q.id) }} className="font-medium underline">{q.name}</Link>
            <span className="flex-1 text-sm text-muted-foreground">{q.items.length} {q.items.length === 1 ? 'item' : 'items'}</span>
            <Badge variant="outline">{doneCount(q)} of {q.items.length} Done</Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddToQueue({ queueId, onAdd, pending }: { queueId: number; onAdd: (source: { workItemId: number } | { ticketKey: string }) => void; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const items = useQuery({ queryKey: ['work-items'], queryFn: () => apiGet('/api/work-items', WorkItemList), enabled: open });
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: () => apiGet('/api/inbox', InboxResponse), enabled: open });
  const queued = useQuery({
    queryKey: ['queues', 'membership', queueId],
    queryFn: async () => {
      const [a, f] = await Promise.all([apiGet('/api/queues?state=active', QueueList), apiGet('/api/queues?state=finished', QueueList)]);
      return new Set([...a, ...f].flatMap((q) => q.items.map((i) => i.id)));
    },
    enabled: open,
  });

  if (!open) return <Button onClick={() => setOpen(true)}>Add</Button>;

  const term = search.trim().toLowerCase();
  const match = (...parts: string[]) => !term || parts.some((p) => p.toLowerCase().includes(term));
  const workItems = (items.data ?? []).filter((i) => i.status !== 'Archived' && !queued.data?.has(i.id) && match(i.key, i.title));
  const workKeys = new Set((items.data ?? []).map((i) => i.key));
  const tickets = (inbox.data?.tickets ?? []).filter((t) => !workKeys.has(t.key) && match(t.key, t.summary));

  return (
    <div role="dialog" aria-label="Add to Queue" className="grid w-full gap-3 rounded-[var(--radius)] border border-border p-4">
      <div className="flex gap-2">
        <Input aria-label="Search" placeholder="Search Work Items and Tickets" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Button variant="ghost" onClick={() => { setOpen(false); setSearch(''); }}>Close</Button>
      </div>
      <div className="max-h-72 space-y-3 overflow-auto">
        <section aria-label="Work Items">
          <h2 className="text-sm font-medium">Work Items</h2>
          {workItems.length === 0 && <p className="text-sm text-muted-foreground">No matching Work Items.</p>}
          <ul>
            {workItems.map((i) => (
              <li key={i.id} className="flex items-baseline gap-3 py-1">
                <span className="font-mono text-sm">{i.key}</span>
                <span className="min-w-0 flex-1 truncate">{i.title}</span>
                <Button variant="ghost" disabled={pending} aria-label={`Add ${i.key}`} onClick={() => onAdd({ workItemId: i.id })}>Add</Button>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="Inbox Tickets">
          <h2 className="text-sm font-medium">Inbox Tickets</h2>
          {tickets.length === 0 && <p className="text-sm text-muted-foreground">No matching Tickets.</p>}
          <ul>
            {tickets.map((t) => (
              <li key={t.key} className="flex items-baseline gap-3 py-1">
                <span className="font-mono text-sm">{t.key}</span>
                <span className="min-w-0 flex-1 truncate">{t.summary}</span>
                <Button variant="ghost" disabled={pending} aria-label={`Add ${t.key}`} onClick={() => onAdd({ ticketKey: t.key })}>Add</Button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

export function QueueDetailPage({ id, rejected }: { id: string; rejected: Rejected }) {
  const [banner, setBanner] = useState<Rejected>(rejected);
  const qc = useQueryClient();
  const queue = useQuery({ queryKey: ['queues', 'detail', id], queryFn: () => apiGet(`/api/queues/${id}`, QueueView) });
  const [actionError, setActionError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: (a: { kind: 'defer' | 'remove'; itemId: number }) =>
      a.kind === 'defer'
        ? apiSend('POST', `/api/queues/${id}/items/${a.itemId}/defer`, undefined, QueueView)
        : apiSend('DELETE', `/api/queues/${id}/items/${a.itemId}`, undefined, QueueView),
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ['queues'] });
      void qc.invalidateQueries({ queryKey: ['work-items'] });
    },
    onError: (e) => setActionError(e.message),
  });

  const add = useMutation({
    mutationFn: (source: { workItemId: number } | { ticketKey: string }) => apiSend('POST', `/api/queues/${id}/items`, source, QueueView),
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ['queues'] });
      void qc.invalidateQueries({ queryKey: ['work-items'] });
      void qc.invalidateQueries({ queryKey: ['inbox'] });
    },
    onError: (e) => setActionError(e.message),
  });

  if (queue.isError) return <p role="alert" className="text-destructive">{queue.error.message}</p>;
  if (!queue.data) return <p role="status" className="text-muted-foreground">Loading…</p>;
  const q = queue.data;

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <Link to="/queues" className="text-sm underline">All Queues</Link>
          <h1 className="text-xl font-semibold">{q.name}</h1>
          <p className="text-sm text-muted-foreground">{doneCount(q)} of {q.items.length} Done{q.finishedAt ? ' · finished' : ''}</p>
        </div>
        {!q.finishedAt && <AddToQueue queueId={q.id} pending={add.isPending} onAdd={(s) => add.mutate(s)} />}
      </div>
      {banner.length > 0 && (
        <div role="alert" className="space-y-2 rounded-[var(--radius)] border border-destructive p-3 text-sm">
          <div className="flex items-center gap-2">
            <p className="flex-1 font-medium">{banner.length} {banner.length === 1 ? 'line was' : 'lines were'} not created</p>
            <Button variant="ghost" onClick={() => setBanner([])}>Dismiss</Button>
          </div>
          <ul className="space-y-1">
            {banner.map((r) => (
              <li key={r.line}>
                <span className="text-muted-foreground">Line {r.line}:</span> <code>{r.text}</code> — {r.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
      {q.items.length === 0 && <p className="text-muted-foreground">This Queue is empty.</p>}
      <ol className="divide-y divide-border rounded-[var(--radius)] border border-border empty:hidden">
        {q.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-baseline gap-3 px-3 py-2">
            <span className="w-6 text-sm text-muted-foreground">{i.position + 1}</span>
            <Link to="/work-items/$id" params={{ id: String(i.id) }} className="flex min-w-0 flex-1 items-baseline gap-3">
              <span className="font-mono text-sm">{i.key}</span>
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
            </Link>
            {i.deferred && <Badge variant="outline">Deferred</Badge>}
            <Badge variant="outline">{i.status}</Badge>
            {!q.finishedAt && (
              <span className="flex gap-1">
                <Button variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ kind: 'defer', itemId: i.id })}>Defer to end</Button>
                <Button variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ kind: 'remove', itemId: i.id })}>Remove from Queue</Button>
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
