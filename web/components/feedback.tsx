import { useEffect, useRef, useState, type FormEvent } from 'react';
import Markdown from 'react-markdown';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  FEEDBACK_DESCRIPTION_MAX, FEEDBACK_TITLE_MAX, FeedbackBody, FeedbackResponse, FeedbackStatus,
} from '@shared/schemas';
import { apiGet, apiSend, ApiRequestError } from '@/lib/api';
import { confirmDialog } from '@/lib/confirm';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

type Fields = { title: string; description: string; bug: boolean };
const EMPTY: Fields = { title: '', description: '', bug: false };

/** Inline validation, using the same limits as the server. */
function validate(f: Fields): { title?: string; description?: string } {
  const issues: { title?: string; description?: string } = {};
  const parsed = FeedbackBody.safeParse(f);
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      const key = i.path[0];
      if ((key === 'title' || key === 'description') && !issues[key]) issues[key] = i.message;
    }
  }
  return issues;
}

function failureMessage(e: Error): string {
  if (e instanceof ApiRequestError) {
    if (e.code === 'token_rejected') return 'GitHub rejected the token, check it in Settings.';
    if (e.code === 'token_missing') return 'No feedback token is set. Add one in Settings.';
    return e.message;
  }
  return 'Could not reach the AI Workplace server. Your text is kept; try again.';
}

function FeedbackDialog({ onClose, onFiled }: { onClose: () => void; onFiled: (r: FeedbackResponse) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [touched, setTouched] = useState(false);
  const [preview, setPreview] = useState(false);
  const dirty = fields.title.trim() !== '' || fields.description.trim() !== '';
  const issues = validate(fields);
  const invalid = Boolean(issues.title || issues.description);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const send = useMutation({
    mutationFn: (body: FeedbackBody) => apiSend('POST', '/api/feedback', body, FeedbackResponse),
    onSuccess: (r) => { onFiled(r); onClose(); },
  });

  const requestClose = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard your unsaved feedback?', confirmLabel: 'Discard', destructive: true }))) return;
    ref.current?.close();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid || send.isPending) return;
    send.mutate(FeedbackBody.parse(fields));
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="feedback-heading"
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); void requestClose(); }}
      className="m-auto w-full max-w-lg rounded-[var(--radius)] border border-border bg-background p-0 text-foreground backdrop:bg-black/40"
    >
      <form aria-label="Send feedback" onSubmit={submit} noValidate className="space-y-4 p-4">
        <h2 id="feedback-heading" className="text-lg font-semibold">Send feedback</h2>
        <Field label="Title" hint={touched && issues.title ? undefined : `Up to ${FEEDBACK_TITLE_MAX} characters.`}>
          <Input name="title" value={fields.title} autoFocus onChange={(e) => setFields({ ...fields, title: e.target.value })} />
        </Field>
        {touched && issues.title && <p role="alert" className="-mt-3 text-sm text-destructive">{issues.title}</p>}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="feedback-description" className="text-sm font-medium">Description</label>
            <div role="group" aria-label="Description mode" className="flex gap-1">
              <Button variant="outline" aria-pressed={!preview} onClick={() => setPreview(false)}>Write</Button>
              <Button variant="outline" aria-pressed={preview} onClick={() => setPreview(true)}>Preview</Button>
            </div>
          </div>
          {preview ? (
            <div
              aria-label="Description preview"
              className="prose-sm min-h-[13rem] space-y-2 rounded-[var(--radius)] border border-border p-3 text-sm [&_a]:underline [&_code]:bg-muted [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-auto [&_pre]:bg-muted [&_pre]:p-2"
            >
              {fields.description.trim() ? <Markdown>{fields.description}</Markdown> : <p className="text-muted-foreground">Nothing to preview.</p>}
            </div>
          ) : (
            <textarea
              id="feedback-description"
              name="description"
              rows={8}
              value={fields.description}
              onChange={(e) => setFields({ ...fields, description: e.target.value })}
              className="w-full rounded-[var(--radius)] border border-border bg-background p-3 font-mono text-sm"
            />
          )}
          <p className="text-xs text-muted-foreground">Markdown is supported. Up to {FEEDBACK_DESCRIPTION_MAX} characters.</p>
        </div>
        {touched && issues.description && <p role="alert" className="-mt-3 text-sm text-destructive">{issues.description}</p>}
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={fields.bug} onChange={(e) => setFields({ ...fields, bug: e.target.checked })} />
          Bug
        </label>
        <p className="text-sm" aria-live="polite">Filing as: <strong>{fields.bug ? 'Bug' : 'Feature Request'}</strong></p>
        <p className="text-xs text-muted-foreground">Do not paste client data. This is filed as a GitHub issue.</p>
        {send.error && <p role="alert" className="text-sm text-destructive">{failureMessage(send.error)}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => void requestClose()}>Cancel</Button>
          <Button type="submit" disabled={send.isPending}>{send.isPending ? 'Sending…' : 'Send'}</Button>
        </div>
      </form>
    </dialog>
  );
}

/** The lower-right speech bubble; only exists once a feedback token is configured. */
export function FeedbackBubble() {
  const status = useQuery({ queryKey: ['feedback'], queryFn: () => apiGet('/api/feedback/status', FeedbackStatus) });
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<FeedbackResponse | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 10_000);
    return () => clearTimeout(t);
  }, [toast]);

  if (!status.data?.configured) return null;
  return (
    <>
      {toast && (
        <div role="status" className="fixed bottom-20 right-4 z-40 flex items-center gap-3 rounded-[var(--radius)] border border-border bg-background px-4 py-3 text-sm shadow-lg">
          <span>Feedback filed.</span>
          <a href={toast.url} target="_blank" rel="noreferrer" className="underline">Open issue #{toast.number}</a>
          <button type="button" aria-label="Dismiss" onClick={() => setToast(null)} className="text-muted-foreground hover:text-foreground">×</button>
        </div>
      )}
      <button
        type="button"
        aria-label="Send feedback"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-50 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:opacity-90"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      </button>
      {open && <FeedbackDialog onClose={() => setOpen(false)} onFiled={setToast} />}
    </>
  );
}
