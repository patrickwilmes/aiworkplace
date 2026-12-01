import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { InboxMergeRequest, InboxResponse, InboxTicket, WorkItem, WorkItemList, type WorkItemStatus } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { useFeature } from '@/lib/setup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { CreateFromMergeRequestDialog } from '@/components/create-from-mr-dialog';

function TicketRow({ ticket, workItems, onError }: { ticket: InboxTicket; workItems: WorkItem[]; onError: (m: string | null) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [linking, setLinking] = useState(false);
  const done = () => {
    onError(null);
    void qc.invalidateQueries({ queryKey: ['inbox'] });
    void qc.invalidateQueries({ queryKey: ['work-items'] });
  };
  const create = useMutation({
    mutationFn: () => apiSend('POST', `/api/inbox/${ticket.key}/create-work-item`, undefined, WorkItem),
    onSuccess: (item) => { done(); void navigate({ to: '/work-items/$id', params: { id: String(item.id) } }); },
    onError: (e) => onError(e.message),
  });
  const dismiss = useMutation({
    mutationFn: () => apiSend('POST', `/api/inbox/${ticket.key}/dismiss`, undefined, InboxResponse),
    onSuccess: done,
    onError: (e) => onError(e.message),
  });
  const link = useMutation({
    mutationFn: (workItemId: number) => apiSend('POST', `/api/inbox/${ticket.key}/link`, { workItemId }, WorkItem),
    onSuccess: done,
    onError: (e) => onError(e.message),
  });
  const candidates = workItems.filter((w) => !w.jiraKey && w.status !== 'Archived');

  return (
    <li className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-3">
        <a href={ticket.url} target="_blank" rel="noreferrer" className="font-mono text-sm underline">{ticket.key}</a>
        <span className="min-w-0 flex-1 truncate">{ticket.summary}</span>
        <Badge variant="outline" title="Jira status (read-only)">{ticket.status}</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => create.mutate()} disabled={create.isPending}>Create Work Item</Button>
        <Button variant="outline" onClick={() => setLinking((l) => !l)} disabled={candidates.length === 0} title={candidates.length ? undefined : 'No unlinked Work Items'}>
          Link to existing…
        </Button>
        <Button variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>Dismiss</Button>
        {linking && (
          <Select aria-label={`Link ${ticket.key} to`} className="w-64" defaultValue="" onChange={(e) => e.target.value && link.mutate(Number(e.target.value))}>
            <option value="" disabled>Choose a Work Item…</option>
            {candidates.map((w) => <option key={w.id} value={w.id}>{w.key}: {w.title}</option>)}
          </Select>
        )}
      </div>
    </li>
  );
}

function MergeRequestRow({ mr, onError }: { mr: InboxMergeRequest; onError: (m: string | null) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ref = { repoPath: mr.repoPath, forge: mr.forge, number: mr.number };
  const [choosing, setChoosing] = useState(false);
  const done = () => {
    onError(null);
    void qc.invalidateQueries({ queryKey: ['inbox'] });
    void qc.invalidateQueries({ queryKey: ['work-items'] });
  };
  const create = useMutation({
    mutationFn: (status: WorkItemStatus) => apiSend('POST', '/api/inbox/merge-requests/create-work-item', { ...ref, status }, WorkItem),
    onSuccess: (item) => { setChoosing(false); done(); void navigate({ to: '/work-items/$id', params: { id: String(item.id) } }); },
    onError: (e) => { setChoosing(false); onError(e.message); },
  });
  const dismiss = useMutation({
    mutationFn: () => apiSend('POST', '/api/inbox/merge-requests/dismiss', ref, InboxResponse),
    onSuccess: done,
    onError: (e) => onError(e.message),
  });
  return (
    <li className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-baseline gap-3">
        <a href={mr.url} target="_blank" rel="noreferrer" className="font-mono text-sm underline">{mr.repoName} !{mr.number}</a>
        <span className="min-w-0 flex-1 truncate">{mr.title}</span>
        {mr.draft && <Badge variant="outline">Draft</Badge>}
        {mr.kind === 'authored'
          ? <Badge variant="outline" title={mr.sourceBranch}>Authored</Badge>
          : <Badge variant="default" title={mr.sourceBranch}>Review Request from {mr.author} (not your work)</Badge>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => setChoosing(true)} disabled={create.isPending}>Create Work Item</Button>
        <Button variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>Dismiss</Button>
      </div>
      {choosing && (
        <CreateFromMergeRequestDialog title={mr.title} pending={create.isPending} onCreate={(s) => create.mutate(s)} onCancel={() => setChoosing(false)} />
      )}
    </li>
  );
}

export function InboxPage() {
  const qc = useQueryClient();
  const jira = useFeature('jira');
  const [error, setError] = useState<string | null>(null);
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: () => apiGet('/api/inbox', InboxResponse) });
  const items = useQuery({ queryKey: ['work-items'], queryFn: () => apiGet('/api/work-items', WorkItemList) });
  const sync = useMutation({
    mutationFn: () => apiSend('POST', jira.available ? '/api/inbox/sync' : '/api/inbox/merge-requests/refresh', undefined, InboxResponse),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ['inbox'] }); void qc.invalidateQueries({ queryKey: ['work-items'] }); void qc.invalidateQueries({ queryKey: ['setup'] }); },
    onError: (e) => { setError(e.message); void qc.invalidateQueries({ queryKey: ['inbox'] }); void qc.invalidateQueries({ queryKey: ['setup'] }); },
  });

  // Sync once when the page opens and Jira is configured.
  const synced = useRef(false);
  useEffect(() => {
    if (jira.loaded && !synced.current) {
      synced.current = true;
      sync.mutate();
    }
  }, [jira.loaded, jira.available]);

  const last = inbox.data?.lastSync;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Inbox</h1>
          <p className="text-sm text-muted-foreground">Jira Tickets and open Merge Requests waiting to become a Work Item. Read-only: nothing is ever written to Jira.</p>
        </div>
        <Button variant="outline" disabled={!jira.loaded || sync.isPending} onClick={() => sync.mutate()}>
          {sync.isPending ? 'Syncing…' : 'Sync now'}
        </Button>
      </div>

      {!jira.available && (
        <p role="status" className="rounded-[var(--radius)] border border-dashed border-border p-3 text-sm text-muted-foreground">
          {jira.reason} <Link to="/settings" className="underline">Open Settings</Link>
        </p>
      )}
      {(error || (last && !last.ok)) && (
        <p role="alert" className="rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">
          {error ?? last?.message} <Link to="/setup" className="underline">See Setup</Link>
        </p>
      )}
      {inbox.data && last?.ok && <p className="text-xs text-muted-foreground">{last.message}, {new Date(last.at).toLocaleTimeString()}.</p>}
      {inbox.data?.mergeRequestsError && (
        <p role="status" className="rounded-[var(--radius)] border border-dashed border-border p-3 text-sm text-muted-foreground whitespace-pre-line">
          Merge Requests could not be listed: {inbox.data.mergeRequestsError} <Link to="/setup" className="underline">See Setup</Link>
        </p>
      )}
      {inbox.data && inbox.data.tickets.length === 0 && inbox.data.mergeRequests.length === 0 && jira.available && !sync.isPending && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">Inbox zero. Nothing waiting.</p>
      )}
      {inbox.data && inbox.data.tickets.length > 0 && (
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {inbox.data.tickets.map((t) => <TicketRow key={t.key} ticket={t} workItems={items.data ?? []} onError={setError} />)}
        </ul>
      )}
      {inbox.data && inbox.data.mergeRequests.length > 0 && (
        <ul aria-label="Merge Requests" className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {inbox.data.mergeRequests.map((m) => <MergeRequestRow key={`${m.repoPath}:${m.number}`} mr={m} onError={setError} />)}
        </ul>
      )}
    </div>
  );
}
