import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';
import { BranchList, LinkList, MergeRequestView, ScanResult, SettingsResponse, type WorktreeStatus, type DanglingReason, type LaunchTarget, type Link, type WorkItem } from '@shared/schemas';
import { worktreeName } from '@shared/naming';
import { apiGet, apiSend } from '@/lib/api';
import { useFeature } from '@/lib/setup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input, Select } from '@/components/ui/field';
import { DeleteWorktreePanel } from '@/components/delete-worktree-panel';
import { PipelineDetail, StatusBadge } from '@/components/pipeline-view';

function StatusBadges({ status }: { status: WorktreeStatus | null }) {
  if (!status) return <Badge variant="outline" title="git status could not be read">status unknown</Badge>;
  const parts = [
    status.staged && `${status.staged} staged`,
    status.unstaged && `${status.unstaged} modified`,
    status.untracked && `${status.untracked} untracked`,
  ].filter(Boolean).join(', ');
  return (
    <>
      {status.conflicted > 0 && <Badge variant="destructive">{status.conflicted} conflicted</Badge>}
      {status.dirty ? <Badge variant="destructive" title={parts}>dirty</Badge> : <Badge variant="outline">clean</Badge>}
      {status.unpushed ? <Badge variant="destructive" title="Commits that exist on no remote">{status.unpushed} unpushed</Badge> : null}
      {status.compare && (status.ahead || status.behind) ? (
        <Badge variant="outline" title={`Compared with ${status.compareRef}`}>
          {status.ahead ? `↑${status.ahead}` : ''}{status.ahead && status.behind ? ' ' : ''}{status.behind ? `↓${status.behind}` : ''}
          <span className="ml-1 text-muted-foreground">{status.compare === 'upstream' ? 'upstream' : 'base'}</span>
        </Badge>
      ) : null}
    </>
  );
}

const reasonText: Record<DanglingReason, string> = {
  repo_missing: 'The Repository folder no longer exists.',
  repo_unreadable: 'git cannot read this Repository.',
  worktree_missing: 'The worktree folder was deleted, but git still lists it (run `git worktree prune` in the Repository).',
  worktree_unregistered: 'The Repository no longer has this worktree.',
};

function LinkRow({ link, onUnlink }: { link: Link; onUnlink: () => void }) {
  const vscode = useFeature('vscode');
  const [error, setError] = useState<string | null>(null);
  const open = useMutation({
    mutationFn: (target: LaunchTarget) => apiSend('POST', `/api/links/${link.id}/open`, { target }),
    onSuccess: () => setError(null),
    onError: (e) => setError(e.message),
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canOpen = link.state === 'ok' && !!link.worktreePath;
  return (
    <li className="space-y-1 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{link.repoName}</span>
        <code className="text-xs">{link.branch}</code>
        {link.state === 'dangling' ? <Badge variant="destructive">dangling</Badge> : <Badge variant="success">ok</Badge>}
        {link.state === 'ok' && <StatusBadges status={link.status} />}
        {link.mr && <Badge variant={'default'}>{link.mr.forge === 'github' ? 'PR #' : 'MR !'}{link.mr.number}</Badge>}
        {link.liveBranch && link.liveBranch !== link.branch && (
          <Badge variant="outline" title="The worktree currently has a different branch checked out">now on {link.liveBranch}</Badge>
        )}
        {!link.managed && <Badge variant="outline">repo no longer managed</Badge>}
        <span className="flex-1" />
        {canOpen && (
          <>
            <RouterLink to="/links/$id" params={{ id: String(link.id) }} className="rounded-[var(--radius)] border border-border px-3 py-1.5 text-sm hover:bg-muted"
              aria-label={`Details for ${link.repoName} ${link.branch}`}>Details</RouterLink>
            <Button variant="outline" disabled={!vscode.available || open.isPending} title={vscode.reason ?? undefined}
              aria-label={`Open ${link.repoName} ${link.branch} in VS Code`} onClick={() => open.mutate('vscode')}>VS Code</Button>
            <Button variant="outline" disabled={open.isPending} aria-label={`Open ${link.repoName} ${link.branch} in terminal`} onClick={() => open.mutate('terminal')}>Terminal</Button>
            <Button variant="outline" disabled={open.isPending} aria-label={`Open ${link.repoName} ${link.branch} in Claude Code`} onClick={() => open.mutate('claude')}>Claude</Button>
          </>
        )}
        {canOpen && <Button variant="outline" aria-label={`Delete worktree ${link.repoName} ${link.branch}`} onClick={() => setConfirmDelete(true)}>Delete worktree</Button>}
        <Button variant="ghost" aria-label={`Unlink ${link.repoName} ${link.branch}`} onClick={onUnlink}>Unlink</Button>
      </div>
      {link.worktreePath && <p className="break-all font-mono text-xs text-muted-foreground">{link.worktreePath}</p>}
 {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {link.reason && <p role="status" className="text-sm text-destructive">{reasonText[link.reason]}</p>}
      {confirmDelete && <DeleteWorktreePanel link={link} onClose={() => setConfirmDelete(false)} />}
    </li>
  );
}

function AttachedMergeRequest({ link }: { link: Link }) {
  const mr = link.mr!;
  const view = useQuery({
    queryKey: ['links', link.id, 'mr-status'],
    queryFn: () => apiGet(`/api/links/${link.id}/merge-request-status`, MergeRequestView),
    retry: false,
    staleTime: 30_000,
  });
  const info = view.data?.mr;
  const [open, setOpen] = useState(false);
  const label = `${link.repoName} ${mr.forge === 'github' ? 'PR #' : 'MR !'}${mr.number}`;
  return (
    <li className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <a href={mr.url} target="_blank" rel="noreferrer" className="font-mono text-sm underline" aria-label={`Open ${label} on the Forge`}>
          {link.repoName} {mr.forge === 'github' ? '#' : '!'}{mr.number}
        </a>
        <code className="text-xs">{link.branch}</code>
        {info && <Badge variant={info.state === 'open' ? 'success' : 'outline'}>{info.state}</Badge>}
        {info?.draft && <Badge variant="outline">Draft</Badge>}
        {view.data && (
          <button type="button" aria-expanded={open} aria-label={`Pipeline for ${label}`} onClick={() => setOpen((o) => !o)}>
            {view.data.pipeline
              ? <StatusBadge status={view.data.pipeline.status} />
              : <Badge variant="outline">{view.data.pipelineError ? 'pipeline unavailable' : 'no pipeline'}</Badge>}
          </button>
        )}
        {view.isError && <span className="text-xs text-muted-foreground" title={view.error.message}>state unavailable</span>}
      </div>
      {open && view.data && <PipelineDetail linkId={link.id} pipeline={view.data.pipeline} pipelineError={view.data.pipelineError} />}
    </li>
  );
}

export function Links({ item }: { item: WorkItem }) {
  const qc = useQueryClient();
  const git = useFeature('git');
  const key = ['work-items', String(item.id), 'links'];
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const links = useQuery({
    queryKey: key,
    queryFn: () => apiGet(`/api/work-items/${item.id}/links`, LinkList),
    // Safety-net poll (visible tabs only); the live stream normally gets there first.
    refetchInterval: (settings.data?.pollIntervalMinutes ?? 5) * 60_000,
    refetchOnWindowFocus: true,
  });
  const refresh = useMutation({
    mutationFn: () => apiGet(`/api/work-items/${item.id}/links?refresh=1`, LinkList),
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (e) => setError(e.message),
  });
  const repos = useQuery({ queryKey: ['repositories'], queryFn: () => apiGet('/api/repositories', ScanResult), staleTime: 30_000 });
  const managed = repos.data?.repositories.filter((r) => r.managed) ?? [];

  const [repoPath, setRepoPath] = useState('');
  const [attachPath, setAttachPath] = useState('');
  const [mode, setMode] = useState<'create' | 'attach'>('create');
  const [branchKind, setBranchKind] = useState<'new' | 'existing'>('new');
  const [existingBranch, setExistingBranch] = useState('');
  const [branchEdit, setBranchEdit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = managed.find((r) => r.path === repoPath);
  const folderName = worktreeName(item.key, item.title);
  const defaultBranch = selected ? `${selected.managed!.branchPrefix}${folderName}` : '';
  const branchName = branchEdit ?? defaultBranch;
  const branchesUrl = `/api/work-items/${item.id}/branches?repoPath=${encodeURIComponent(repoPath)}`;
  const branchesEnabled = !!repoPath && mode === 'create';
  // Local refs show immediately; the fetching query fills in remote-only branches when it finishes.
  const localBranches = useQuery({
    queryKey: ['work-items', String(item.id), 'branches', repoPath, 'local'],
    queryFn: () => apiGet(branchesUrl, BranchList),
    enabled: branchesEnabled,
    retry: false,
  });
  const fetchedBranches = useQuery({
    queryKey: ['work-items', String(item.id), 'branches', repoPath, 'fetched'],
    queryFn: () => apiGet(`${branchesUrl}&fetch=1`, BranchList),
    enabled: branchesEnabled,
    retry: false,
    staleTime: 60_000,
  });
  const branchList = fetchedBranches.data ?? localBranches.data;
  const fetchWarning = fetchedBranches.error?.message ?? fetchedBranches.data?.fetchError ?? null;
  const branchError = fetchedBranches.data ? null : localBranches.error?.message ?? null;
  const linkedPaths = new Set(links.data?.map((l) => l.worktreePath));
  const attachable = selected?.worktrees.filter((w) => !w.isMain && !w.prunable && w.branch && !linkedPaths.has(w.path)) ?? [];

  const onSuccess = (data: Link[]) => {
    setError(null);
    qc.setQueryData(key, data);
    void qc.invalidateQueries({ queryKey: ['work-items'] });
    void qc.invalidateQueries({ queryKey: ['repositories'] });
  };
  const create = useMutation({
    mutationFn: () => apiSend('POST', `/api/work-items/${item.id}/worktrees`, branchKind === 'existing' ? { repoPath, existingBranch } : { repoPath, branch: branchName }, LinkList),
    onSuccess,
    onError: (e) => setError(e.message),
  });
  const attach = useMutation({
    mutationFn: () => apiSend('POST', `/api/work-items/${item.id}/links`, { repoPath, worktreePath: attachPath }, LinkList),
    onSuccess: (d) => { onSuccess(d); setAttachPath(''); },
    onError: (e) => setError(e.message),
  });
  const unlink = useMutation({
    mutationFn: (id: number) => apiSend('DELETE', `/api/links/${id}`, undefined),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['work-items'] }); },
    onError: (e) => setError(e.message),
  });

  const attachedMrs = links.data?.filter((l) => l.mr) ?? [];

  return (
    <>
    {attachedMrs.length > 0 && (
      <section aria-label="Merge Requests" className="space-y-2">
        <h2 className="text-sm font-semibold text-muted-foreground">Merge Requests</h2>
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {attachedMrs.map((l) => <AttachedMergeRequest key={l.id} link={l} />)}
        </ul>
      </section>
    )}
    <section aria-label="Worktrees" className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted-foreground">Worktrees</h2>
        <Button variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? 'Refreshing…' : 'Refresh'}</Button>
      </div>
      {links.error && <p role="alert" className="text-sm text-destructive">{links.error.message}</p>}
      {links.data && links.data.length === 0 && <p className="text-sm text-muted-foreground">No worktrees linked yet.</p>}
      {links.data && links.data.length > 0 && (
        <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
          {links.data.map((l) => <LinkRow key={l.id} link={l} onUnlink={() => unlink.mutate(l.id)} />)}
        </ul>
      )}

      {!git.available ? (
        <p role="status" className="rounded-[var(--radius)] border border-dashed border-border p-3 text-sm text-muted-foreground">
          {git.reason} <RouterLink to="/setup" className="underline">See Setup</RouterLink>
        </p>
      ) : managed.length === 0 ? (
        <p role="status" className="rounded-[var(--radius)] border border-dashed border-border p-3 text-sm text-muted-foreground">
          Worktrees need a Managed Repository. <RouterLink to="/repositories" className="underline">Choose one on the Repositories page.</RouterLink>
        </p>
      ) : (
        <div className="space-y-2 rounded-[var(--radius)] border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Repository" className="w-56" value={repoPath} onChange={(e) => { setRepoPath(e.target.value); setAttachPath(''); setBranchEdit(null); setExistingBranch(''); }}>
              <option value="">Choose a Managed Repository…</option>
              {managed.map((r) => <option key={r.path} value={r.path}>{r.name}</option>)}
            </Select>
            <Button variant={mode === 'create' ? 'default' : 'outline'} onClick={() => setMode('create')}>New worktree</Button>
            <Button variant={mode === 'attach' ? 'default' : 'outline'} onClick={() => setMode('attach')}>Attach existing</Button>
          </div>
          {mode === 'create' ? (
            <div className="space-y-1">
              <div className="flex gap-2">
                <Button variant={branchKind === 'new' ? 'default' : 'outline'} onClick={() => setBranchKind('new')}>New branch</Button>
                <Button variant={branchKind === 'existing' ? 'default' : 'outline'} onClick={() => setBranchKind('existing')}>Existing branch</Button>
              </div>
              {branchKind === 'new' ? (
                selected && (
                  <>
                    <label className="block text-xs text-muted-foreground">
                      Branch name
                      <Input aria-label="Branch name" className="mt-1 w-96" value={branchName} onChange={(e) => setBranchEdit(e.target.value)} />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Created from <code>origin/{selected.managed!.baseBranch ?? 'default'}</code> after a fetch, in the folder <code>{folderName}</code>.
                    </p>
                  </>
                )
              ) : (
                <>
                  <div className="flex items-start gap-2">
                    <Combobox
                      label="Existing branch"
                      className="w-96"
                      value={existingBranch}
                      onChange={setExistingBranch}
                      disabled={!repoPath}
                      placeholder={repoPath ? (branchList ? 'Search branches…' : 'Loading branches…') : 'Choose a Repository first'}
                      options={branchList?.branches.map((b) => ({ value: b.name, disabled: b.disabled, hint: b.reason })) ?? []}
                    />
                    <Button variant="outline" disabled={!repoPath || fetchedBranches.isFetching} onClick={() => void fetchedBranches.refetch()}>
                      {fetchedBranches.isFetching ? 'Fetching…' : 'Refresh branches'}
                    </Button>
                  </div>
                  {branchError && <p role="alert" className="text-sm text-destructive">{branchError}</p>}
                  {fetchWarning && <p role="status" className="text-sm text-amber-600">Could not fetch from origin; showing branches known locally. {fetchWarning}</p>}
                  <p className="text-xs text-muted-foreground">
                    A remote-only branch becomes a local branch tracking <code>origin/&lt;name&gt;</code>; a local branch is checked out untouched, in the folder <code>{folderName}</code>.
                  </p>
                </>
              )}
              <Button disabled={!repoPath || (branchKind === 'new' ? !branchName.trim() : !existingBranch) || create.isPending} onClick={() => create.mutate()}>
                {create.isPending ? 'Fetching and creating…' : 'Create worktree'}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select aria-label="Existing worktree" className="w-80" value={attachPath} disabled={!repoPath} onChange={(e) => setAttachPath(e.target.value)}>
                <option value="">{repoPath ? (attachable.length ? 'Choose a worktree…' : 'No unlinked worktrees') : 'Choose a Repository first'}</option>
                {attachable.map((w) => <option key={w.path} value={w.path}>{w.branch} — {w.path}</option>)}
              </Select>
              <Button disabled={!attachPath || attach.isPending} onClick={() => attach.mutate()}>Attach</Button>
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
    </>
  );
}
