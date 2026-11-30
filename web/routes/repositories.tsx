import { Fragment, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Forge as ForgeSchema, ScanResult, type AmbiguityKind, type AmbiguousCheckout, type CheckoutDecision, type Forge, type RepositoryInfo } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';

const forgeLabel: Record<Forge, string> = { gitlab: 'GitLab', github: 'GitHub', unknown: 'Unknown' };

const kindLabel: Record<AmbiguityKind, string> = {
  stray_worktree: 'Worktree outside storage',
  orphaned_worktree: 'Orphaned worktree',
  main_missing: 'Main repository missing',
  prunable_worktree: 'Stale worktree entry',
  nested_repo: 'Nested repository',
  broken_git: 'Unreadable .git',
};
const decisionLabel: Record<CheckoutDecision, string> = {
  repository: 'This is a Repository',
  worktree: 'This is a Worktree of…',
  ignore: 'Ignore',
};

function useScanMutations() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const onSuccess = (data: ScanResult) => {
    setError(null);
    qc.setQueryData(['repositories'], data);
  };
  const onError = (e: Error) => setError(e.message);
  return { error, setError, onSuccess, onError };
}

function ManageForm({ repo, onDone }: { repo: RepositoryInfo; onDone: () => void }) {
  const { error, onSuccess, onError } = useScanMutations();
  const save = useMutation({
    mutationFn: (body: object) => apiSend('PUT', '/api/managed-repos', body, ScanResult),
    onSuccess: (d) => { onSuccess(d); onDone(); },
    onError,
  });
  const unmanage = useMutation({
    mutationFn: () => apiSend('DELETE', `/api/managed-repos?path=${encodeURIComponent(repo.path)}`, undefined, ScanResult),
    onSuccess: (d) => { onSuccess(d); onDone(); },
    onError,
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const override = String(f.get('forgeOverride') ?? '');
    save.mutate({
      path: repo.path,
      branchPrefix: String(f.get('branchPrefix') ?? ''),
      baseBranch: String(f.get('baseBranch') ?? ''),
      forgeOverride: override ? ForgeSchema.parse(override) : null,
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-3 bg-muted/50 p-3 sm:grid-cols-3" aria-label={`Manage ${repo.name}`}>
      <Field label="Branch prefix" hint="e.g. feature/ — new branches become <prefix><key>-<slug>">
        <Input name="branchPrefix" defaultValue={repo.managed?.branchPrefix ?? ''} />
      </Field>
      <Field label="Base branch" hint="Empty = the remote's default">
        <Input name="baseBranch" defaultValue={repo.managed?.baseBranch ?? ''} placeholder="main" />
      </Field>
      <Field label="Forge override" hint="Only if the remote host is not recognised">
        <Select name="forgeOverride" defaultValue={repo.managed?.forgeOverride ?? ''}>
          <option value="">Auto-detect</option>
          <option value="gitlab">GitLab</option>
          <option value="github">GitHub</option>
        </Select>
      </Field>
      {error && <p role="alert" className="text-sm text-destructive sm:col-span-3">{error}</p>}
      <div className="flex gap-2 sm:col-span-3">
        <Button type="submit" disabled={save.isPending}>{repo.managed ? 'Save' : 'Manage this Repository'}</Button>
        {repo.managed && <Button variant="outline" onClick={() => unmanage.mutate()}>Stop managing</Button>}
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function AmbiguousRow({ item, repos }: { item: AmbiguousCheckout; repos: RepositoryInfo[] }) {
  const { error, onSuccess, onError } = useScanMutations();
  const [choosing, setChoosing] = useState(false);
  const decide = useMutation({
    mutationFn: (body: object) => apiSend('PUT', '/api/checkout-decisions', { path: item.path, ...body }, ScanResult),
    onSuccess,
    onError,
  });
  const clear = useMutation({
    mutationFn: () => apiSend('DELETE', `/api/checkout-decisions?path=${encodeURIComponent(item.path)}`, undefined, ScanResult),
    onSuccess,
    onError,
  });
  const candidates = repos.filter((r) => r.path !== item.path);

  return (
    <li className="space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{item.name}</span>
        <Badge variant="outline">{kindLabel[item.kind]}</Badge>
      </div>
      <p className="break-all font-mono text-xs text-muted-foreground">{item.path}</p>
      <p className="text-sm">{item.explanation}</p>
      {item.decision ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="success">
            {item.decision.decision === 'worktree' ? `Worktree of ${item.decision.worktreeOf}` : decisionLabel[item.decision.decision]}
          </Badge>
          <Button variant="ghost" onClick={() => clear.mutate()}>Undo</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {item.options.map((o) =>
            o === 'worktree' ? (
              <Button key={o} variant="outline" disabled={candidates.length === 0} onClick={() => setChoosing((c) => !c)}>{decisionLabel[o]}</Button>
            ) : (
              <Button key={o} variant={o === 'ignore' ? 'ghost' : 'outline'} disabled={decide.isPending} onClick={() => decide.mutate({ decision: o })}>
                {decisionLabel[o]}
              </Button>
            ),
          )}
          {choosing && (
            <Select aria-label={`Repository that ${item.name} is a Worktree of`} className="w-64" defaultValue=""
              onChange={(e) => e.target.value && decide.mutate({ decision: 'worktree', worktreeOf: e.target.value })}>
              <option value="" disabled>{item.mainPath ? 'Choose a Repository… (detected: ' + item.mainPath.split('/').pop() + ')' : 'Choose a Repository…'}</option>
              {candidates.map((r) => <option key={r.path} value={r.path}>{r.name}</option>)}
            </Select>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </li>
  );
}

function Ambiguous({ items, repos }: { items: AmbiguousCheckout[]; repos: RepositoryInfo[] }) {
  const open = items.filter((i) => !i.decision);
  const resolved = items.filter((i) => i.decision);
  if (!items.length) return null;
  return (
    <section aria-label="Ambiguous Checkouts" className="space-y-2">
      <h2 className="text-sm font-semibold text-muted-foreground">
        Ambiguous Checkouts {open.length > 0 && <Badge variant="destructive">{open.length} to resolve</Badge>}
      </h2>
      <p className="text-xs text-muted-foreground">The scan will not guess. Tell it what each of these is; your answer is remembered.</p>
      {open.length > 0 && (
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {open.map((i) => <AmbiguousRow key={i.path} item={i} repos={repos} />)}
        </ul>
      )}
      {resolved.length > 0 && (
        <details className="rounded-[var(--radius)] border border-border">
          <summary className="cursor-pointer px-3 py-2 text-sm">Resolved ({resolved.length})</summary>
          <ul className="divide-y divide-border">{resolved.map((i) => <AmbiguousRow key={i.path} item={i} repos={repos} />)}</ul>
        </details>
      )}
    </section>
  );
}

export function RepositoriesPage() {
  const qc = useQueryClient();
  const [managing, setManaging] = useState<string | null>(null);
  const { data, error, isPending, isFetching } = useQuery({
    queryKey: ['repositories'],
    queryFn: () => apiGet('/api/repositories', ScanResult),
    staleTime: 30_000,
  });
  const rescan = () =>
    qc.fetchQuery({ queryKey: ['repositories'], queryFn: () => apiGet('/api/repositories?refresh=1', ScanResult), staleTime: 0 });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Repositories</h1>
          {data && (
            <p className="text-sm text-muted-foreground">
              {data.repositories.length} in <code className="break-all">{data.projectsRoot}</code>
              {data.cached ? ' (cached)' : ''}
            </p>
          )}
        </div>
        <Button variant="outline" disabled={isFetching} onClick={() => void rescan()}>
          {isFetching ? 'Scanning…' : 'Rescan'}
        </Button>
      </div>
      {isPending && <p>Scanning…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error.message} <Link to="/settings" className="underline">Check the Projects Root in Settings</Link>
        </p>
      )}
      {data && <Ambiguous items={data.ambiguous} repos={data.repositories} />}
      {data?.repositories.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">
          No git repositories found directly under the Projects Root.
        </p>
      )}
      {data && data.repositories.length > 0 && (
        <div className="relative overflow-x-auto rounded-[var(--radius)] border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2">Repository</th>
                <th scope="col" className="px-3 py-2">Branch</th>
                <th scope="col" className="px-3 py-2">Forge</th>
                <th scope="col" className="px-3 py-2 text-right">Worktrees</th>
                <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.repositories.map((r) => (
                <Fragment key={r.path}>
                  <tr>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2 font-medium">
                        {r.name} {r.managed && <Badge variant="success">Managed</Badge>}
                      </div>
                      {r.error && <div className="text-xs text-destructive">{r.error}</div>}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{r.branch ?? '—'}</td>
                    <td className="px-3 py-2">
                      <Badge variant={r.forge === 'unknown' ? 'outline' : 'default'} title={r.remoteUrl ? `origin: ${r.remoteUrl}` : 'No origin remote'}>
                        {forgeLabel[r.forge]}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.worktreeCount}</td>
                    <td className="px-3 py-2 text-right">
                      <Button variant="ghost" onClick={() => setManaging(managing === r.path ? null : r.path)}>
                        {r.managed ? 'Settings' : 'Manage…'}
                      </Button>
                    </td>
                  </tr>
                  {managing === r.path && (
                    <tr><td colSpan={5} className="p-0"><ManageForm repo={r} onDone={() => setManaging(null)} /></td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
