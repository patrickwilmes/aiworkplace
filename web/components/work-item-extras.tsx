import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CurrentSprintResponse, SprintMembersResponse, ChecklistSectionList, Reference, ReferenceList, Todo, TodoList, WorkItem } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { useFeature } from '@/lib/setup';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';

/** Markdown notes with edit/preview and debounced autosave. */
export function Notes({ item }: { item: WorkItem }) {
  const qc = useQueryClient();
  const [text, setText] = useState(item.notesMd);
  const [preview, setPreview] = useState(false);
  const [state, setState] = useState<'saved' | 'saving' | 'error'>('saved');
  const lastSaved = useRef(item.notesMd);
  const save = useMutation({
    mutationFn: (notesMd: string) => apiSend('PATCH', `/api/work-items/${item.id}`, { notesMd }, WorkItem),
    onSuccess: (_d, notesMd) => { lastSaved.current = notesMd; setState('saved'); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: () => setState('error'),
  });

  useEffect(() => {
    if (text === lastSaved.current) return;
    setState('saving');
    const t = setTimeout(() => save.mutate(text), 700);
    return () => clearTimeout(t);
  }, [text]);

  return (
    <section aria-label="Notes" className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted-foreground">Notes</h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground" role="status">
            {state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : 'Save failed, will retry on next edit'}
          </span>
          <Button variant="outline" onClick={() => setPreview((p) => !p)}>{preview ? 'Edit' : 'Preview'}</Button>
        </div>
      </div>
      {preview ? (
        <div className="prose-sm min-h-32 space-y-2 rounded-[var(--radius)] border border-border p-3 text-sm [&_a]:underline [&_code]:bg-muted [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-auto [&_pre]:bg-muted [&_pre]:p-2">
          {text.trim() ? <Markdown>{text}</Markdown> : <p className="text-muted-foreground">Nothing to preview.</p>}
        </div>
      ) : (
        <textarea
          aria-label="Notes (Markdown)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          className="w-full rounded-[var(--radius)] border border-border bg-background p-3 font-mono text-sm"
        />
      )}
    </section>
  );
}

export function Todos({ workItemId }: { workItemId: number }) {
  const qc = useQueryClient();
  const key = ['work-items', String(workItemId), 'todos'];
  const { data = [], error } = useQuery({ queryKey: key, queryFn: () => apiGet(`/api/work-items/${workItemId}/todos`, TodoList) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['work-items'] }); };
  const [err, setErr] = useState<string | null>(null);
  const opts = { onSuccess: () => { setErr(null); refresh(); }, onError: (e: Error) => setErr(e.message) };
  const add = useMutation({ mutationFn: (text: string) => apiSend('POST', `/api/work-items/${workItemId}/todos`, { text }, Todo), ...opts });
  const patch = useMutation({ mutationFn: (v: { id: number; body: object }) => apiSend('PATCH', `/api/todos/${v.id}`, v.body, Todo), ...opts });
  const del = useMutation({ mutationFn: (id: number) => apiSend('DELETE', `/api/todos/${id}`, undefined), ...opts });
  const reorder = useMutation({ mutationFn: (ids: number[]) => apiSend('PUT', `/api/work-items/${workItemId}/todos/order`, { ids }, TodoList), ...opts });

  const move = (i: number, d: -1 | 1) => {
    const ids = data.map((t) => t.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    reorder.mutate(ids);
  };

  return (
    <section aria-label="To-dos" className="space-y-2">
      <h2 className="text-sm font-semibold text-muted-foreground">
        To-dos {data.length > 0 && `(${data.filter((t) => t.done).length}/${data.length})`}
      </h2>
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      <ul className="divide-y divide-border rounded-[var(--radius)] border border-border empty:hidden">
        {data.map((t, i) => (
          <li key={t.id} className="flex items-center gap-2 px-3 py-1.5">
            <input type="checkbox" aria-label={`Done: ${t.text}`} checked={t.done} onChange={(e) => patch.mutate({ id: t.id, body: { done: e.target.checked } })} />
            <span className={t.done ? 'flex-1 text-muted-foreground line-through' : 'flex-1'}>{t.text}</span>
            <Button variant="ghost" aria-label={`Move up: ${t.text}`} disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
            <Button variant="ghost" aria-label={`Move down: ${t.text}`} disabled={i === data.length - 1} onClick={() => move(i, 1)}>↓</Button>
            <Button variant="ghost" aria-label={`Delete: ${t.text}`} onClick={() => del.mutate(t.id)}>✕</Button>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const text = String(new FormData(form).get('text') ?? '').trim();
          if (text) add.mutate(text, { onSuccess: () => form.reset() });
        }}
      >
        <Input name="text" aria-label="New to-do" placeholder="Add a to-do" />
        <Button type="submit">Add</Button>
      </form>
      {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
    </section>
  );
}

/** Hand-curated titled web addresses for a Work Item; usable on archived items too. */
export function References({ workItemId }: { workItemId: number }) {
  const qc = useQueryClient();
  const key = ['work-items', String(workItemId), 'references'];
  const { data = [], error } = useQuery({ queryKey: key, queryFn: () => apiGet(`/api/work-items/${workItemId}/references`, ReferenceList) });
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: (v: { title: string; url: string }) => apiSend('POST', `/api/work-items/${workItemId}/references`, v, Reference),
    onSuccess: () => { setErr(null); setTitle(''); setUrl(''); void refresh(); },
    onError: (e: Error) => setErr(e.message),
  });
  const del = useMutation({
    mutationFn: (id: number) => apiSend('DELETE', `/api/references/${id}`, undefined),
    onSuccess: () => { setErr(null); void refresh(); },
    onError: (e: Error) => setErr(e.message),
  });

  return (
    <section aria-label="References" className="space-y-2">
      <h2 className="text-sm font-semibold text-muted-foreground">References</h2>
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      {data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No References yet. Add a title and a URL below.</p>
      ) : (
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {data.map((r) => (
            <li key={r.id} className="flex items-center gap-2 px-3 py-1.5">
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex-1 truncate text-sm underline">{r.title}</a>
              <Button variant="ghost" aria-label={`Remove Reference: ${r.title}`} onClick={() => del.mutate(r.id)}>✕</Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => { e.preventDefault(); add.mutate({ title, url }); }}
      >
        <Input aria-label="Reference title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Input aria-label="Reference URL" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="submit" disabled={add.isPending}>Add</Button>
      </form>
      {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
    </section>
  );
}

export function SpecPath({ item }: { item: WorkItem }) {
  const qc = useQueryClient();
  const vscode = useFeature('vscode');
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (specPath: string) => apiSend('PATCH', `/api/work-items/${item.id}`, { specPath }, WorkItem),
    onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setErr(e.message),
  });
  const open = useMutation({
    mutationFn: () => apiSend('POST', `/api/work-items/${item.id}/open-spec`, undefined),
    onSuccess: () => setErr(null),
    onError: (e) => setErr(e.message),
  });
  return (
    <section aria-label="Spec file" className="space-y-1">
      <h2 className="text-sm font-semibold text-muted-foreground">Spec file</h2>
      <form
        key={item.specPath ?? ''}
        className="flex gap-2"
        onSubmit={(e) => { e.preventDefault(); save.mutate(String(new FormData(e.currentTarget).get('specPath') ?? '')); }}
      >
        <Input name="specPath" aria-label="Spec file path" defaultValue={item.specPath ?? ''} placeholder="/absolute/path/to/spec.md" />
        <Button type="submit" variant="outline">Save</Button>
        <Button disabled={!item.specPath || !vscode.available || open.isPending} onClick={() => open.mutate()}>Open in VS Code</Button>
      </form>
      {!vscode.available && <p className="text-xs text-muted-foreground">{vscode.reason}</p>}
      {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
    </section>
  );
}

/** The Status Checklists of a Work Item: current and past tickable, future locked. */
export function StatusChecklists({ workItemId }: { workItemId: number }) {
  const qc = useQueryClient();
  const key = ['work-items', String(workItemId), 'checklists'];
  const { data = [], error } = useQuery({ queryKey: key, queryFn: () => apiGet(`/api/work-items/${workItemId}/checklists`, ChecklistSectionList) });
  const [err, setErr] = useState<string | null>(null);
  const tick = useMutation({
    mutationFn: (v: { id: string; ticked: boolean }) => apiSend('PUT', `/api/work-items/${workItemId}/checklist-items/${v.id}`, { ticked: v.ticked }),
    onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setErr(e.message),
  });
  const sections = data.filter((s) => s.items.length > 0);
  const skippedSections = data.filter((s) => s.skipped);
  if (!error && sections.length === 0) return null;
  return (
    <section aria-label="Status checklists" className="space-y-3">
      <h2 className="text-sm font-semibold text-muted-foreground">Status checklists</h2>
      {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
      {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
      {sections.map((s) => (
        <div key={s.status} aria-label={`Checklist: ${s.status}`} className={s.state === 'future' ? 'opacity-60' : undefined}>
          <h3 className="mb-1 text-xs font-medium">
            {s.status} {s.state === 'current' && '(current)'}{s.state === 'future' && '(locked until reached)'}
            {' '}<span className="text-muted-foreground">{s.items.filter((i) => i.ticked).length}/{s.items.length}</span>
          </h3>
          <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
            {s.items.map((i) => (
              <li key={i.id} className="flex items-center gap-2 px-3 py-1.5">
                <input
                  type="checkbox"
                  aria-label={`${s.status}: ${i.text}`}
                  checked={i.ticked}
                  disabled={s.state === 'future'}
                  onChange={(e) => tick.mutate({ id: i.id, ticked: e.target.checked })}
                />
                <span className={i.ticked ? 'flex-1 text-muted-foreground line-through' : 'flex-1'}>{i.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {skippedSections.length > 0 && (
        <div aria-label="Skipped Statuses" className="rounded-[var(--radius)] border border-border px-3 py-2 text-sm">
          <h3 className="mb-1 text-xs font-medium">Skipped Statuses</h3>
          <ul>
            {skippedSections.map((s) => (
              <li key={s.status}>
                Skipped: {s.status} ({s.items.filter((i) => !i.ticked).length} open): {s.items.filter((i) => !i.ticked).map((i) => i.text).join('; ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Add or remove a Work Item as an Explicit Member of the active Sprint. Renders nothing without an active Sprint. */
export function SprintMembership({ item }: { item: WorkItem }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const current = useQuery({ queryKey: ['sprints', 'current'], queryFn: () => apiGet('/api/sprints/current', CurrentSprintResponse) });
  const active = !!current.data?.enabled && !!current.data.active;
  const members = useQuery({
    queryKey: ['work-items', 'sprint-members'],
    queryFn: () => apiGet('/api/sprints/current/members', SprintMembersResponse),
    enabled: active,
  });
  const isMember = members.data?.workItemIds.includes(item.id) ?? false;
  const toggle = useMutation({
    mutationFn: () => apiSend(isMember ? 'DELETE' : 'PUT', `/api/sprints/current/members/${item.id}`, undefined),
    onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e: Error) => setErr(e.message),
  });
  if (!active || item.status === 'Archived') return null;
  return (
    <section aria-label="Sprint" className="flex items-center gap-2">
      <Button variant="outline" onClick={() => toggle.mutate()} disabled={toggle.isPending || members.isPending}>
        {isMember ? 'Remove from Sprint' : 'Add to Sprint'}
      </Button>
      {err && <span role="alert" className="text-sm text-destructive">{err}</span>}
    </section>
  );
}
