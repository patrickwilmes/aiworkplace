import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChangedFile, ChangesResponse, FileDiffResponse, type StageBody } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FileDiff } from '@/components/diff-view';

type Selection = { path: string; origPath: string | null; staged: boolean; untracked: boolean };

const codeLabel = (code: string, staged: boolean) => {
  const c = staged ? code[0] : code[1];
  return ({ M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', '?': 'untracked' } as Record<string, string>)[c ?? ''] ?? c;
};

function FileRow({ f, staged, selected, onSelect, onToggle, busy }: {
  f: ChangedFile; staged: boolean; selected: boolean; onSelect: () => void; onToggle: () => void; busy: boolean;
}) {
  return (
    <li className={selected ? 'bg-muted' : ''}>
      <div className="flex items-center gap-2 px-3 py-1.5">
        <button type="button" onClick={onSelect} aria-pressed={selected} className="min-w-0 flex-1 truncate text-left font-mono text-sm hover:underline">
          {f.origPath ? `${f.origPath} → ${f.path}` : f.path}
        </button>
        <Badge variant="outline">{f.conflicted ? 'conflict' : codeLabel(f.code, staged)}</Badge>
        <Button variant="ghost" disabled={busy || f.conflicted} aria-label={`${staged ? 'Unstage' : 'Stage'} ${f.path}`} onClick={onToggle}>
          {staged ? '− Unstage' : '+ Stage'}
        </Button>
      </div>
    </li>
  );
}

export function ChangesPanel({ linkId }: { linkId: number }) {
  const qc = useQueryClient();
  const key = ['links', linkId, 'changes'];
  const changes = useQuery({ queryKey: key, queryFn: () => apiGet(`/api/links/${linkId}/changes`, ChangesResponse) });
  const [sel, setSel] = useState<Selection | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshAll = (data: ChangesResponse) => {
    setError(null);
    qc.setQueryData(key, data);
    void qc.invalidateQueries({ queryKey: ['links', linkId, 'diff'] });
    void qc.invalidateQueries({ queryKey: ['links', linkId, 'commits'] });
    void qc.invalidateQueries({ queryKey: ['work-items'] });
  };
  const act = useMutation({
    mutationFn: (v: { op: 'stage' | 'unstage'; body: StageBody }) => apiSend('POST', `/api/links/${linkId}/${v.op}`, v.body, ChangesResponse),
    onSuccess: refreshAll,
    onError: (e) => {
      setError(e.message);
      void qc.invalidateQueries({ queryKey: ['links', linkId] }); // the diff probably moved: reload it
    },
  });

  const files = changes.data?.files ?? [];
  const stagedFiles = files.filter((f) => f.staged);
  const otherFiles = files.filter((f) => f.unstaged || f.untracked || f.conflicted);

  // Drop a selection whose file no longer has that kind of change.
  useEffect(() => {
    if (!sel) return;
    const f = files.find((x) => x.path === sel.path);
    const still = f && (sel.staged ? f.staged : f.unstaged || f.untracked);
    if (!still) setSel(null);
  }, [files, sel]);

  const diff = useQuery({
    queryKey: ['links', linkId, 'diff', sel?.path, sel?.staged, sel?.untracked],
    enabled: !!sel,
    queryFn: () => {
      const q = new URLSearchParams({ path: sel!.path });
      if (sel!.origPath) q.set('origPath', sel!.origPath);
      if (sel!.staged) q.set('staged', '1');
      if (sel!.untracked) q.set('untracked', '1');
      return apiGet(`/api/links/${linkId}/diff?${q}`, FileDiffResponse);
    },
  });

  const toggle = (f: ChangedFile, staged: boolean) =>
    act.mutate({ op: staged ? 'unstage' : 'stage', body: { path: f.path, origPath: f.origPath } });
  const pick = (f: ChangedFile, staged: boolean) => setSel({ path: f.path, origPath: f.origPath, staged, untracked: f.untracked });

  if (changes.isPending) return <p>Loading changes…</p>;
  if (changes.error) return <p role="alert" className="text-destructive">{changes.error.message}</p>;

  const hunkable = !!sel && !sel.untracked && !!diff.data?.file && !diff.data.file.binary && diff.data.file.status !== 'renamed';

  return (
    <section aria-label="Changes" className="space-y-4">
      {files.length === 0 && (
        <p className="rounded-[var(--radius)] border border-dashed border-border p-6 text-center text-muted-foreground">Working tree clean. Nothing to commit.</p>
      )}

      {stagedFiles.length > 0 && (
        <div>
          <h2 className="mb-1 text-sm font-semibold text-muted-foreground">Staged ({stagedFiles.length})</h2>
          <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
            {stagedFiles.map((f) => (
              <FileRow key={`s-${f.path}`} f={f} staged selected={sel?.path === f.path && sel.staged} busy={act.isPending}
                onSelect={() => pick(f, true)} onToggle={() => toggle(f, true)} />
            ))}
          </ul>
        </div>
      )}
      {otherFiles.length > 0 && (
        <div>
          <h2 className="mb-1 text-sm font-semibold text-muted-foreground">Changes ({otherFiles.length})</h2>
          <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
            {otherFiles.map((f) => (
              <FileRow key={`u-${f.path}`} f={f} staged={false} selected={sel?.path === f.path && !sel.staged} busy={act.isPending}
                onSelect={() => pick(f, false)} onToggle={() => toggle(f, false)} />
            ))}
          </ul>
        </div>
      )}

      {sel && (
        <div aria-label="Diff" className="space-y-1">
          {diff.isPending && <p className="text-sm">Loading diff…</p>}
          {diff.error && <p role="alert" className="text-sm text-destructive">{diff.error.message}</p>}
          {diff.data && !diff.data.file && <p className="text-sm text-muted-foreground">No differences.</p>}
          {diff.data?.file && (
            <FileDiff
              file={diff.data.file}
              hunkActions={hunkable ? (h) => (
                <Button variant="outline" disabled={act.isPending} aria-label={`${sel.staged ? 'Unstage' : 'Stage'} hunk ${h.header}`}
                  onClick={() => act.mutate({ op: sel.staged ? 'unstage' : 'stage', body: { path: sel.path, hunks: [h.id] } })}>
                  {sel.staged ? '− Unstage hunk' : '+ Stage hunk'}
                </Button>
              ) : undefined}
            />
          )}
          {sel.untracked && <p className="text-xs text-muted-foreground">New files are staged as a whole.</p>}
        </div>
      )}

      {error && <p role="alert" className="rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">{error}</p>}

      <CommitForm linkId={linkId} data={changes.data} onDone={refreshAll} onError={setError} />
    </section>
  );
}

function CommitForm({ linkId, data, onDone, onError }: {
  linkId: number; data: ChangesResponse; onDone: (d: ChangesResponse) => void; onError: (m: string | null) => void;
}) {
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const head = data.head;
  const staged = data.files.some((f) => f.staged);
  const commit = useMutation({
    mutationFn: () => apiSend('POST', `/api/links/${linkId}/commit`, { message, amend }, ChangesResponse),
    onSuccess: (d) => { setMessage(''); setAmend(false); onDone(d); },
    onError: (e) => onError(e.message),
  });
  const canSubmit = amend ? (message.trim() !== '' || staged) : staged && message.trim() !== '';

  const toggleAmend = (on: boolean) => {
    setAmend(on);
    if (on && head && !message) setMessage(head.body ? `${head.subject}\n\n${head.body}` : head.subject);
    if (!on && head && message === (head.body ? `${head.subject}\n\n${head.body}` : head.subject)) setMessage('');
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (canSubmit) commit.mutate(); };

  return (
    <form onSubmit={submit} className="space-y-2 rounded-[var(--radius)] border border-border p-3" aria-label="Commit">
      <label className="block text-sm font-medium" htmlFor="commit-message">Commit message</label>
      <textarea id="commit-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={4}
        placeholder="Summary on the first line, details below"
        className="w-full rounded-[var(--radius)] border border-border bg-background p-2 font-mono text-sm" />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!canSubmit || commit.isPending}>
          {commit.isPending ? 'Committing…' : amend ? 'Amend commit' : 'Commit staged changes'}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={amend} disabled={!head || head.pushed} onChange={(e) => toggleAmend(e.target.checked)} />
          Amend last commit{head ? <span className="text-muted-foreground">: {head.subject}</span> : null}
        </label>
      </div>
      {head?.pushed && <p className="text-xs text-muted-foreground">The last commit is already on a remote, so it cannot be amended (that would need a force-push).</p>}
      {!staged && !amend && <p className="text-xs text-muted-foreground">Stage something to commit it.</p>}
    </form>
  );
}
