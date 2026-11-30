import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';
import { Link, MergeRequestDraft } from '@shared/schemas';
import { apiGet, apiSend } from '@/lib/api';
import { useFeature } from '@/lib/setup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { MergeRequestStatus } from '@/components/pipeline-view';

const mrWord = (forge: string) => (forge === 'github' ? 'Pull Request' : 'Merge Request');

export function MergeRequestPanel({ linkId }: { linkId: number }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const link = useQuery({ queryKey: ['links', linkId], queryFn: () => apiGet(`/api/links/${linkId}`, Link) });
  const draft = useQuery({
    queryKey: ['links', linkId, 'mr-draft'],
    queryFn: () => apiGet(`/api/links/${linkId}/merge-request-draft`, MergeRequestDraft),
  });
  const gitlab = useFeature('gitlab');
  const github = useFeature('github');

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isDraft, setIsDraft] = useState(false);
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (draft.data && !seeded) {
      setTitle(draft.data.title);
      setDescription(draft.data.description);
      setSeeded(true);
    }
  }, [draft.data, seeded]);

  const refreshed = (d: Link) => {
    setError(null);
    qc.setQueryData(['links', linkId], d);
    void qc.invalidateQueries({ queryKey: ['links', linkId] });
    void qc.invalidateQueries({ queryKey: ['work-items'] });
  };
  const push = useMutation({
    mutationFn: () => apiSend('POST', `/api/links/${linkId}/push`, undefined, Link),
    onSuccess: refreshed,
    onError: (e) => setError(e.message),
  });
  const create = useMutation({
    mutationFn: () => apiSend('POST', `/api/links/${linkId}/merge-request`, { title, description, draft: isDraft }, Link),
    onSuccess: refreshed,
    onError: (e) => setError(e.message),
  });

  if (link.isPending || draft.isPending) return <p>Loading…</p>;
  if (link.error || draft.error) return <p role="alert" className="text-destructive">{(link.error ?? draft.error)!.message}</p>;
  const l = link.data;
  const d = draft.data;
  const word = mrWord(d.forge);
  const forgeGate = d.forge === 'gitlab' ? gitlab : d.forge === 'github' ? github : null;
  const unpushed = l.status?.unpushed ?? 0;

  return (
    <section aria-label="Push and Merge Request" className="space-y-5">
      <div className="space-y-2 rounded-[var(--radius)] border border-border p-3">
        <h2 className="text-sm font-semibold text-muted-foreground">1. Push</h2>
        <p className="text-sm">
          Branch <code>{d.sourceBranch}</code> → <code>origin/{d.sourceBranch}</code>{' '}
          {d.pushed ? (unpushed ? <Badge variant="destructive">{unpushed} unpushed</Badge> : <Badge variant="success">up to date</Badge>) : <Badge variant="outline">not on origin yet</Badge>}
        </p>
        {d.pushBlocked ? (
          <p role="status" className="text-sm text-destructive">{d.pushBlocked}</p>
        ) : (
          <Button disabled={push.isPending || (d.pushed && unpushed === 0)} onClick={() => push.mutate()}>
            {push.isPending ? 'Pushing…' : 'Push branch'}
          </Button>
        )}
        <p className="text-xs text-muted-foreground">Never forced, and never to default or protected branches.</p>
      </div>

      <div className="space-y-2 rounded-[var(--radius)] border border-border p-3">
        <h2 className="text-sm font-semibold text-muted-foreground">2. {word}</h2>
        {l.mr ? (
          <div className="space-y-2">
            <p className="text-sm">
              <Badge variant="default">{mrWord(l.mr.forge)} {l.mr.forge === 'github' ? '#' : '!'}{l.mr.number}</Badge>{' '}
              <span className="text-xs text-muted-foreground">Read-only view. Review and merge on the forge.</span>
            </p>
            <MergeRequestStatus linkId={linkId} />
          </div>
        ) : d.forge === 'unknown' ? (
          <p role="status" className="text-sm text-muted-foreground">
            The forge for this Repository is unknown. Add its hostname in <RouterLink to="/settings" className="underline">Settings</RouterLink> or set a forge override on the Repositories page.
          </p>
        ) : forgeGate && !forgeGate.available ? (
          <p role="status" className="text-sm text-muted-foreground">{forgeGate.reason} <RouterLink to="/setup" className="underline">See Setup</RouterLink></p>
        ) : (
          <form className="space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
            <p className="text-sm text-muted-foreground">Target branch: <code>{d.targetBranch ?? 'unknown'}</code>. Nothing is merged by this app.</p>
            <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} required /></Field>
            <Field label="Description" hint="Your private notes are not included. Add what you want reviewers to see.">
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4}
                className="w-full rounded-[var(--radius)] border border-border bg-background p-2 text-sm" />
            </Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isDraft} onChange={(e) => setIsDraft(e.target.checked)} /> Create as draft</label>
            <Button type="submit" disabled={!d.pushed || !!d.pushBlocked || create.isPending || !title.trim()}>
              {create.isPending ? 'Creating…' : `Create ${word}`}
            </Button>
            {!d.pushed && <p className="text-xs text-muted-foreground">Push the branch first.</p>}
          </form>
        )}
      </div>
      {error && <p role="alert" className="whitespace-pre-wrap rounded-[var(--radius)] border border-destructive p-3 text-sm text-destructive">{error}</p>}
    </section>
  );
}
