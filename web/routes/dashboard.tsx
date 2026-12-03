import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CurrentSprintResponse, DashboardItem, DashboardOption, DashboardResponse, EndPlan, GenerateDescriptionResult, SprintView, WorkItemDetail, WorkItemList } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

function Description({ id, current }: { id: number; current: WorkItemDetail['description'] }) {
  const qc = useQueryClient();
  const gen = useMutation({
    mutationFn: () => apiSend('POST', `/api/work-items/${id}/description`, {}, GenerateDescriptionResult),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['work-items', 'detail', id] }),
  });
  const note = gen.data?.state === 'unavailable' ? gen.data.message : gen.isError ? gen.error.message : null;
  return (
    <div>
      <h3 className="font-medium">What was done</h3>
      {current.state === 'generated'
        ? <p className="whitespace-pre-wrap">{current.text}</p>
        : <p className="text-muted-foreground">Not generated yet.</p>}
      <Button variant="outline" disabled={gen.isPending} onClick={() => gen.mutate()}>
        {gen.isPending ? 'Generating…' : current.state === 'generated' ? 'Regenerate' : 'Generate'}
      </Button>
      {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

const optionValue = (o: DashboardOption) => (o.kind === 'current' ? 'current' : String(o.id));

function FrozenDetail({ frozen }: { frozen: NonNullable<DashboardItem['frozen']> }) {
  const { description, mergeRequests } = frozen;
  return (
    <div className="mt-1 space-y-2 rounded-[var(--radius)] border border-border p-3 text-sm">
      <div>
        <h3 className="font-medium">What was done</h3>
        {description.state === 'generated'
          ? <p className="whitespace-pre-wrap">{description.text}</p>
          : <p className="text-muted-foreground">Not generated yet.</p>}
      </div>
      <div>
        <h3 className="font-medium">Merge Requests</h3>
        {mergeRequests.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul>
            {mergeRequests.map((m) => (
              <li key={m.linkId}>
                <a className="underline" href={m.url} target="_blank" rel="noopener noreferrer">{m.forge === 'gitlab' ? '!' : '#'}{m.number}</a>
                {m.state && <span className="ml-2 rounded border border-border px-1 text-xs">{m.state}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Detail({ id }: { id: number }) {
  const q = useQuery({ queryKey: ['work-items', 'detail', id], queryFn: () => apiGet(`/api/work-items/${id}/detail`, WorkItemDetail) });
  if (q.isPending) return <p className="text-sm">Loading…</p>;
  if (q.isError) return <p role="alert" className="text-sm text-destructive">{q.error.message}</p>;
  const { description, references, mergeRequests } = q.data;
  return (
    <div className="mt-1 space-y-2 rounded-[var(--radius)] border border-border p-3 text-sm">
      <Description id={id} current={description} />
      <div>
        <h3 className="font-medium">References</h3>
        {references.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul>{references.map((r) => <li key={r.id}><a className="underline" href={r.url} target="_blank" rel="noopener noreferrer">{r.title}</a></li>)}</ul>
        )}
      </div>
      <div>
        <h3 className="font-medium">Merge Requests</h3>
        {mergeRequests.length === 0 ? <p className="text-muted-foreground">None.</p> : (
          <ul>
            {mergeRequests.map((m) => (
              <li key={m.linkId}>
                <a className="underline" href={m.url} target="_blank" rel="noopener noreferrer">{m.forge === 'gitlab' ? '!' : '#'}{m.number}</a>
                {m.state && <span className="ml-2 rounded border border-border px-1 text-xs">{m.state}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Section({ title, items, onRemove }: { title: string; items: DashboardItem[]; onRemove?: (id: number) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section aria-label={title} className="space-y-1">
      <h2 className="font-medium">{title}</h2>
      <ul className="space-y-1">
        {items.map((i) => (
          <li key={i.id} className="text-sm"><button type="button" className="text-left hover:underline" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}><span className="font-mono">{i.key}</span> {i.title}</button>
            {i.explicit && onRemove && (
              <Button variant="outline" className="ml-2" aria-label={`Remove ${i.key} from Sprint`} onClick={() => onRemove(i.id)}>Remove</Button>
            )}
            {open === i.id && (i.frozen ? <FrozenDetail frozen={i.frozen} /> : <Detail id={i.id} />)}
          </li>
        ))}
      </ul>
    </section>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString();

export function DashboardPage() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const current = useQuery({ queryKey: ['sprints', 'current'], queryFn: () => apiGet('/api/sprints/current', CurrentSprintResponse) });
  const [selection, setSelection] = useState<string | undefined>(undefined);
  const shown = useQuery({
    queryKey: ['work-items', 'sprint-dashboard', selection],
    queryFn: () => apiGet(`/api/dashboard${selection ? `?sprint=${selection}` : ''}`, DashboardResponse),
    enabled: !!current.data,
  });
  const refresh = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['sprints'] });
    void qc.invalidateQueries({ queryKey: ['work-items', 'sprint-dashboard'] });
    void qc.invalidateQueries({ queryKey: ['settings'] });
  };
  const all = useQuery({
    queryKey: ['work-items'],
    queryFn: () => apiGet('/api/work-items', WorkItemList),
    enabled: !!current.data?.active,
  });
  const addMember = useMutation({
    mutationFn: (id: number) => apiSend('PUT', `/api/sprints/current/members/${id}`, undefined),
    onSuccess: refresh,
    onError: (e) => setError(e.message),
  });
  const removeMember = useMutation({
    mutationFn: (id: number) => apiSend('DELETE', `/api/sprints/current/members/${id}`, undefined),
    onSuccess: refresh,
    onError: (e) => setError(e.message),
  });
  const start = useMutation({
    mutationFn: (name: string) => apiSend('POST', '/api/sprints', name ? { name } : {}, SprintView),
    onSuccess: refresh,
    onError: (e) => setError(e.message),
  });
  const [confirming, setConfirming] = useState(false);
  const [skipped, setSkipped] = useState<number[]>([]);
  const [allowUnpushed, setAllowUnpushed] = useState(false);
  const endPlan = useQuery({
    queryKey: ['sprints', 'end-plan'],
    queryFn: () => apiGet('/api/sprints/current/end-plan', EndPlan),
    enabled: confirming,
    gcTime: 0,
    staleTime: 0,
  });
  const closeConfirm = () => { setConfirming(false); setSkipped([]); setAllowUnpushed(false); };
  const end = useMutation({
    mutationFn: (planHash: string) =>
      apiSend('POST', '/api/sprints/current/end', { confirm: true, planHash, exclude: skipped, allowUnpushed }, SprintView),
    onSuccess: () => { closeConfirm(); void qc.invalidateQueries(); refresh(); },
    onError: (e) => { setError(e.message); void endPlan.refetch(); },
  });

  if (current.isPending) return <p>Loading…</p>;
  if (current.isError) return <p role="alert" className="text-destructive">{current.error.message}</p>;
  const { active, hasSprints } = current.data;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 text-xl font-semibold">Dashboard</h1>
        {active && <Button variant="outline" onClick={() => setConfirming(true)} disabled={confirming}>End Sprint</Button>}
      </div>
      {confirming && (
        <section aria-label="End Sprint confirmation" className="space-y-3 rounded-[var(--radius)] border-2 border-destructive p-4">
          <h2 className="text-lg font-semibold">End this Sprint?</h2>
          <p className="text-sm">The Snapshot is taken first. Then every Done Work Item is archived, including ones outside the Sprint. Untick an item to keep it Done until the next End.</p>
          {endPlan.isPending && <p>Preparing the plan…</p>}
          {endPlan.isError && <p role="alert" className="text-destructive">{endPlan.error.message}</p>}
          {endPlan.data && (() => {
            const plan = endPlan.data;
            const ticked = plan.items.filter((i) => !skipped.includes(i.workItemId));
            const needsOverride = ticked.some((i) => i.unpushedOnly);
            const stuck = ticked.some((i) => i.problems.length > 0 && !(i.unpushedOnly && allowUnpushed));
            return (
              <>
                {plan.items.length === 0 && <p className="text-sm text-muted-foreground">No Work Items are Done, so nothing will be archived.</p>}
                <ul className="space-y-2">
                  {plan.items.map((i) => (
                    <li key={i.workItemId} className="text-sm">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={!skipped.includes(i.workItemId)}
                          onChange={(e) => setSkipped(e.target.checked ? skipped.filter((x) => x !== i.workItemId) : [...skipped, i.workItemId])}
                        />
                        <span className="font-mono">{i.key}</span> {i.title}
                      </label>
                      {i.problems.length > 0 && <ul className="ml-6 list-disc text-destructive">{i.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                    </li>
                  ))}
                </ul>
                {needsOverride && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={allowUnpushed} onChange={(e) => setAllowUnpushed(e.target.checked)} />
                    Archive items with unpushed commits anyway
                  </label>
                )}
                <div className="flex gap-2">
                  <Button disabled={stuck || end.isPending} onClick={() => end.mutate(plan.planHash)}>{end.isPending ? 'Ending…' : 'End Sprint and archive'}</Button>
                  <Button variant="outline" onClick={closeConfirm}>Cancel</Button>
                </div>
              </>
            );
          })()}
        </section>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {shown.data && shown.data.options.length > 0 && (
        <select
          aria-label="Sprint to show"
          className="rounded-[var(--radius)] border border-border bg-background px-2 py-1 text-sm"
          value={shown.data.selected ? optionValue(shown.data.selected) : ''}
          onChange={(e) => setSelection(e.target.value)}
        >
          {shown.data.options.map((o) => (
            <option key={`${o.kind}-${o.id}`} value={optionValue(o)}>
              {o.kind === 'current' ? `Current Sprint: ${o.name}` : o.name}
            </option>
          ))}
        </select>
      )}
      {active && (
        <p role="status">Current Sprint: <strong>{active.name}</strong> <span className="text-sm text-muted-foreground">(started {when(active.startedAt)})</span></p>
      )}
      {active && (
        <form
          aria-label="Add Work Item"
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const id = Number(new FormData(e.currentTarget).get('workItem'));
            if (id) addMember.mutate(id);
          }}
        >
          <select name="workItem" aria-label="Work Item to add" className="rounded-[var(--radius)] border border-border bg-background px-2 py-1 text-sm" defaultValue="">
            <option value="" disabled>Add Work Item…</option>
            {(all.data ?? []).filter((w) => w.status !== 'Archived').map((w) => (
              <option key={w.id} value={w.id}>{w.key} {w.title}</option>
            ))}
          </select>
          <Button type="submit" variant="outline" disabled={addMember.isPending}>Add Work Item</Button>
        </form>
      )}
      {shown.data?.view && (() => {
        const view = shown.data.view;
        const onRemove = shown.data.selected?.kind === 'current' ? (id: number) => removeMember.mutate(id) : undefined;
        return (
          <div className="space-y-4">
            {view.done.length > 0 && <Section title="Done" items={view.done} onRemove={onRemove} />}
            {view.groups.map((g) => <Section key={g.status} title={g.status} items={g.items} onRemove={onRemove} />)}
            {view.done.length === 0 && view.groups.length === 0 && (
              <p className="text-sm text-muted-foreground">{onRemove ? 'Nothing has changed in this Sprint yet.' : 'Nothing was recorded in this Sprint.'}</p>
            )}
          </div>
        );
      })()}
      {!active && (
        <form
          aria-label="Start Sprint"
          className="grid max-w-md gap-3 rounded-[var(--radius)] border border-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start.mutate(String(new FormData(e.currentTarget).get('name') ?? '').trim());
          }}
        >
          {!hasSprints && (
            <p className="text-sm text-muted-foreground">
              Sprint Review lets you bracket a stretch of work into a Sprint and present what you accomplished. Start a Sprint to begin collecting work.
            </p>
          )}
          <Field label="Name (optional)" hint="Defaults to the date range.">
            <Input name="name" />
          </Field>
          <div><Button type="submit" disabled={start.isPending}>Start Sprint</Button></div>
        </form>
      )}
    </div>
  );
}
