import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SettingsResponse, WorkItem } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { useFeature } from '@/lib/setup';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';

function CreateTicketDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => apiSend('POST', `/api/work-items/${item.id}/jira-ticket`, { title, description }, WorkItem),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['work-items'] }); onClose(); },
    onError: (e) => setError(e.message),
  });
  useEffect(() => { ref.current?.showModal(); }, []);
  const s = settings.data;
  const defaults = [
    ['Project', s?.jiraProject],
    ['Issue type', s?.jiraIssueType],
    ...(s?.jiraTicketDefaults ?? []).map((d) => [d.label, d.value]),
  ];

  return (
    <dialog
      ref={ref}
      aria-labelledby="create-ticket-heading"
      onClose={onClose}
      className="m-auto w-full max-w-md rounded-[var(--radius)] border border-border bg-background p-0 text-foreground backdrop:bg-black/40"
    >
      <div className="space-y-3 p-4">
        <h2 id="create-ticket-heading" className="text-lg font-semibold">Create Jira Ticket</h2>
        <label className="block space-y-1 text-sm font-medium">
          Title
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          Description
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={5}
            className="w-full rounded-[var(--radius)] border border-border bg-background p-2 text-sm font-normal"
          />
        </label>
        <dl aria-label="Ticket Defaults" className="space-y-1 rounded-[var(--radius)] bg-muted p-2 text-sm">
          {defaults.map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono">{value || '—'}</dd>
            </div>
          ))}
        </dl>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => ref.current?.close()}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || !title.trim()}>Create</Button>
        </div>
      </div>
    </dialog>
  );
}

/** Ticket link once a Ticket exists; otherwise the Create Jira Ticket action, hidden when Jira isn't connected. */
export function JiraTicketAction({ item }: { item: WorkItem }) {
  const [open, setOpen] = useState(false);
  const { available } = useFeature('jira');
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  if (item.jiraKey) {
    const host = settings.data?.jiraHost.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!host) return null;
    return (
      <a href={`https://${host}/browse/${encodeURIComponent(item.jiraKey)}`} target="_blank" rel="noopener noreferrer" className="text-sm underline">
        Ticket {item.jiraKey}
      </a>
    );
  }
  if (!available) return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>Create Jira Ticket</Button>
      {open && <CreateTicketDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}
