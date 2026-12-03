import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { CHECKLIST_ITEM_MAX, effectiveStatuses, Settings, SettingsResponse, WORK_ITEM_STATUSES, type WorkItemStatus } from '@shared/schemas';
import { INSTALL_OTHER, modelOptions } from '@shared/ollamaModels';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const argv = (s: string) => s.split(/\s+/).filter(Boolean);

function TokenForm({ isSet, label, path, hint }: { isSet: boolean; label: string; path: string; hint?: string }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const done = () => { setError(null); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['setup'] }); void qc.invalidateQueries({ queryKey: ['feedback'] }); };
  const set = useMutation({
    mutationFn: (token: string) => apiSend('PUT', path, { token }, SettingsResponse),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });
  const clear = useMutation({
    mutationFn: () => apiSend('DELETE', path, undefined, SettingsResponse),
    onSuccess: done,
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const token = String(new FormData(form).get('token') ?? '');
    if (token) set.mutate(token, { onSuccess: () => form.reset() });
  };
  return (
    <form onSubmit={submit} className="space-y-2" aria-label={label}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {label} {isSet ? <Badge variant="success">stored in Keychain</Badge> : <Badge variant="outline">not set</Badge>}
      </div>
      <div className="flex gap-2">
        <Input name="token" type="password" autoComplete="off" placeholder={isSet ? '•••••••• (enter a new token to replace)' : 'Paste token'} />
        <Button type="submit" disabled={set.isPending}>{isSet ? 'Replace' : 'Save'}</Button>
        {isSet && <Button variant="outline" onClick={() => clear.mutate()}>Remove</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Stored in the macOS Keychain only. It is never shown again or saved to disk.{hint ? ` ${hint}` : ''}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}

type Item = { id?: string; text: string };

/** Editable Status Checklist template for one Status. Every edit sends the whole ordered list. */
function ChecklistEditor({ status, items }: { status: WorkItemStatus; items: Item[] }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (next: Item[]) => apiSend('PUT', `/api/settings/checklists/${encodeURIComponent(status)}`, { items: next }, SettingsResponse),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setError(e.message),
  });
  const move = (i: number, d: -1 | 1) => {
    const next = [...items];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    save.mutate(next);
  };
  return (
    <section aria-label={`Checklist: ${status}`} className="space-y-1">
      <h3 className="text-sm font-medium">{status}</h3>
      <ul className="space-y-1">
        {items.map((it, i) => (
          <li key={it.id} className="flex items-center gap-2">
            <Input
              aria-label={`Rename: ${it.text}`}
              defaultValue={it.text}
              maxLength={CHECKLIST_ITEM_MAX}
              onBlur={(e) => {
                const text = e.target.value.trim();
                if (text === it.text) return;
                if (!text) { e.target.value = it.text; setError('Item text is required'); return; }
                save.mutate(items.map((x, j) => (j === i ? { ...x, text } : x)));
              }}
            />
            <Button variant="ghost" type="button" aria-label={`Move up: ${it.text}`} disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
            <Button variant="ghost" type="button" aria-label={`Move down: ${it.text}`} disabled={i === items.length - 1} onClick={() => move(i, 1)}>↓</Button>
            <Button variant="ghost" type="button" aria-label={`Delete: ${it.text}`} onClick={() => save.mutate(items.filter((_, j) => j !== i))}>✕</Button>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const text = String(new FormData(form).get('text') ?? '').trim();
          if (!text) { setError('Item text is required'); return; }
          save.mutate([...items, { text }], { onSuccess: () => form.reset() });
        }}
      >
        <Input name="text" aria-label={`Add item to ${status}`} placeholder="Add a Checklist Item" maxLength={CHECKLIST_ITEM_MAX} />
        <Button type="submit" variant="outline">Add</Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}

const ModelList = z.object({ models: z.array(z.string()) });
const PullStatus = z.object({
  pull: z.object({ model: z.string(), host: z.string(), completed: z.number(), total: z.number() }).nullable(),
  finished: z.object({ id: z.string(), model: z.string(), ok: z.boolean(), error: z.string().optional() }).nullable(),
});

/** Ollama host and a model dropdown of what is installed on the host typed in the form. Ollama being down never blocks saving. */
function OllamaFields({ host: savedHost, model: savedModel }: { host: string; model: string }) {
  const qc = useQueryClient();
  const [host, setHost] = useState(savedHost);
  const hostInput = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(savedModel);
  const [newName, setNewName] = useState('');
  const [installError, setInstallError] = useState<string | null>(null);
  const models = useQuery({
    queryKey: ['ollama-models', host],
    queryFn: () => apiGet(`/api/ollama/models?host=${encodeURIComponent(host)}`, ModelList),
    retry: false,
  });
  const status = useQuery({
    queryKey: ['ollama-pull'],
    queryFn: () => apiGet('/api/ollama/pull', PullStatus),
    refetchInterval: (q) => (q.state.data?.pull ? 1000 : false),
  });
  const pulling = status.data?.pull ?? null;
  const finished = status.data?.finished ?? null;

  // A pull that ends while Settings is open: refresh the list and preselect the new model (unsaved), or show Ollama's message.
  const seen = useRef<string | null | undefined>(undefined);
  const sawPull = useRef(false);
  useEffect(() => {
    if (pulling) sawPull.current = true;
    if (!status.data) return;
    if (seen.current === undefined) seen.current = finished?.id ?? null;
    if (!finished || finished.id === seen.current || !sawPull.current) return;
    seen.current = finished.id;
    if (finished.ok) {
      setInstallError(null);
      setSelected(finished.model);
      void qc.invalidateQueries({ queryKey: ['ollama-models'] });
    } else setInstallError(finished.error ?? 'Install failed');
  }, [status.data, pulling, finished, qc]);

  const install = useMutation({
    mutationFn: (model: string) => apiSend('POST', '/api/ollama/pull', { host: hostInput.current?.value.trim() || host, model }),
    onMutate: () => setInstallError(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ollama-pull'] }),
    onError: (e) => setInstallError(e.message),
  });

  const installed = models.data?.models ?? [];
  const options = modelOptions(installed, savedModel);
  const missing = !!selected && selected !== INSTALL_OTHER && models.isSuccess && !installed.includes(selected);
  const percent = pulling && pulling.total > 0 ? Math.floor((pulling.completed / pulling.total) * 100) : 0;
  const busy = !!pulling || install.isPending;
  return (
    <>
      <Field label="Ollama host" hint="Local model used to describe Sprint work. Nothing is sent to a cloud model.">
        <Input ref={hostInput} name="ollamaHost" defaultValue={savedHost} required onBlur={(e) => setHost(e.target.value.trim() || savedHost)} />
      </Field>
      <Field label="Ollama model">
        <div>
          <div className="flex items-center gap-2">
            <select
              name="ollamaModel"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              className="h-9 w-full rounded-[var(--radius)] border border-border bg-background px-3 text-sm"
            >
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {pulling && <span role="status" className="whitespace-nowrap text-xs text-muted-foreground">Installing {pulling.model} {percent}%</span>}
            {missing && <Button variant="outline" type="button" disabled={busy} onClick={() => install.mutate(selected)}>Install</Button>}
          </div>
          {selected === INSTALL_OTHER && (
            <div className="mt-2 flex items-center gap-2">
              <Input aria-label="Model to install" placeholder="qwen2.5-coder:7b" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <Button variant="outline" type="button" disabled={busy || !newName.trim()} onClick={() => install.mutate(newName.trim())}>Install</Button>
            </div>
          )}
          {installError && <p role="alert" className="mt-1 text-xs text-destructive">Install failed: {installError}</p>}
          {models.isError && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              Could not list models: {models.error.message}{' '}
              <Button variant="outline" type="button" onClick={() => void models.refetch()}>Retry</Button>
            </p>
          )}
        </div>
      </Field>
    </>
  );
}

/** One Ticket Default per line: `Label | customfield_id | raw JSON value`. */
function parseTicketDefaults(text: string) {
  return lines(text).map((line) => {
    const [label = '', fieldId = '', ...rest] = line.split('|');
    return { label: label.trim(), fieldId: fieldId.trim(), value: rest.join('|').trim() };
  });
}

export function SettingsPage() {
  const qc = useQueryClient();
  const { data, error, isPending } = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: (body: unknown) => apiSend('PUT', '/api/settings', body, SettingsResponse),
    onSuccess: () => { setMessage({ ok: true, text: 'Saved.' }); void qc.invalidateQueries({ queryKey: ['sprints'] }); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['setup'] }); },
    onError: (e) => setMessage({ ok: false, text: e.message }),
  });

  if (isPending) return <p>Loading…</p>;
  if (error || !data) return <p role="alert" className="text-destructive">Could not load settings: {error?.message}</p>;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    // Choosing "Install another model…" is not a model: keep the saved one.
    const pickedModel = String(f.get('ollamaModel')).trim();
    const parsed = Settings.safeParse({
      projectsRoot: String(f.get('projectsRoot')).trim(),
      gitlabHosts: lines(String(f.get('gitlabHosts'))),
      jiraHost: String(f.get('jiraHost')).trim(),
      jiraEmail: String(f.get('jiraEmail')).trim(),
      jiraJql: String(f.get('jiraJql')).trim(),
      jiraProject: String(f.get('jiraProject')).trim(),
      jiraIssueType: String(f.get('jiraIssueType')).trim(),
      jiraTicketDefaults: parseTicketDefaults(String(f.get('jiraTicketDefaults'))),
      launchTerminal: argv(String(f.get('launchTerminal'))),
      launchClaude: argv(String(f.get('launchClaude'))),
      stalenessDays: Number(f.get('stalenessDays')),
      pollIntervalMinutes: Number(f.get('pollIntervalMinutes')),
      awaitingDeployEnabled: f.get('awaitingDeployEnabled') === 'on',
      sprintReviewEnabled: f.get('sprintReviewEnabled') === 'on',
      dailyAgendaEnabled: f.get('dailyAgendaEnabled') === 'on',
      ollamaHost: String(f.get('ollamaHost')).trim(),
      ollamaModel: pickedModel === INSTALL_OTHER ? data.ollamaModel : pickedModel,
    });
    if (!parsed.success) return setMessage({ ok: false, text: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    save.mutate(parsed.data);
  };

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <form key={JSON.stringify(data)} onSubmit={submit} className="space-y-4" aria-label="Settings">
        <Field label="Projects Root" hint="Folder scanned for git repositories.">
          <Input name="projectsRoot" defaultValue={data.projectsRoot} required />
        </Field>
        <Field label="GitLab hostnames" hint="One per line. Remotes on these hosts are treated as GitLab (github.com is GitHub).">
          <textarea name="gitlabHosts" rows={2} defaultValue={data.gitlabHosts.join('\n')} className="w-full rounded-[var(--radius)] border border-border bg-background px-3 py-1.5 text-sm" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Jira host" hint="e.g. yourcompany.atlassian.net. Leave empty to disable Jira.">
            <Input name="jiraHost" defaultValue={data.jiraHost} />
          </Field>
          <Field label="Jira email" hint="Jira Cloud only (email + API token). Leave empty for a self-hosted personal access token.">
            <Input name="jiraEmail" type="email" defaultValue={data.jiraEmail} />
          </Field>
          <Field label="Jira JQL"><Input name="jiraJql" defaultValue={data.jiraJql} required /></Field>
          <Field label="Jira project" hint="Project key for Tickets the app creates, e.g. PRJ."><Input name="jiraProject" defaultValue={data.jiraProject} /></Field>
          <Field label="Jira issue type" hint="e.g. Task or Story."><Input name="jiraIssueType" defaultValue={data.jiraIssueType} /></Field>
          <Field label="Ticket Defaults" hint="Extra fields on every created Ticket, one per line: Label | field ID | JSON value. e.g. Sprint | customfield_10020 | 123">
            <textarea
              name="jiraTicketDefaults"
              rows={3}
              defaultValue={data.jiraTicketDefaults.map((d) => `${d.label} | ${d.fieldId} | ${d.value}`).join('\n')}
              className="w-full rounded-[var(--radius)] border border-border bg-background px-3 py-1.5 font-mono text-sm"
            />
          </Field>
          <Field label="Terminal launch command" hint="Program and arguments separated by spaces; {path} is replaced with the worktree path. No shell is involved. e.g. wezterm start --cwd {path}">
            <Input name="launchTerminal" defaultValue={data.launchTerminal.join(' ')} required />
          </Field>
          <Field label="Claude Code launch command" hint="Same format. To start Claude Code in a new terminal, e.g. wezterm start --cwd {path} -- claude">
            <Input name="launchClaude" defaultValue={data.launchClaude.join(' ')} required />
          </Field>
          <Field label="Stale after (days)"><Input name="stalenessDays" type="number" min={1} defaultValue={data.stalenessDays} required /></Field>
          <Field label="Poll interval (minutes)"><Input name="pollIntervalMinutes" type="number" min={1} defaultValue={data.pollIntervalMinutes} required /></Field>
          <OllamaFields host={data.ollamaHost} model={data.ollamaModel} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input name="awaitingDeployEnabled" type="checkbox" defaultChecked={data.awaitingDeployEnabled} />
          Use the Awaiting Deploy Status (after Testing)
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input name="sprintReviewEnabled" type="checkbox" defaultChecked={data.sprintReviewEnabled} />
          Sprint Review: adds a Dashboard and replaces manual Archive
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input name="dailyAgendaEnabled" type="checkbox" defaultChecked={data.dailyAgendaEnabled} />
          Daily Agenda: adds a page that summarises the last 24 hours of work
        </label>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={save.isPending}>Save settings</Button>
          {message && <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>{message.text}</p>}
        </div>
      </form>
      <div className="space-y-4">
        <h2 className="text-lg font-semibold">Status checklists</h2>
        <p className="text-xs text-muted-foreground">Required steps per Status, present on every Work Item in that Status.</p>
        {WORK_ITEM_STATUSES.filter((s) => s !== 'Archived').map((s) => (
          <div key={`${s}:${JSON.stringify(data.checklists[s] ?? [])}`} className={!effectiveStatuses(data.awaitingDeployEnabled).includes(s) ? 'opacity-60' : undefined}>
            <ChecklistEditor status={s} items={data.checklists[s] ?? []} />
          </div>
        ))}
      </div>
      <TokenForm isSet={data.jiraTokenSet} label="Jira API token" path="/api/settings/jira-token" />
      <TokenForm
        isSet={data.feedbackTokenSet}
        label="Feedback token"
        path="/api/settings/feedback-token"
        hint="Fine-grained GitHub token with Issues read/write on this app's repository only. Enables the Feedback bubble."
      />
    </div>
  );
}
