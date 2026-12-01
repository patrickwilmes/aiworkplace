export type ConfirmOptions = {
  title: string;
  message?: string;
  /** Extra detail rendered as a list of groups, each with a heading and bullet items. */
  groups?: { heading: string; items: string[] }[];
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
};

const BUTTON = 'inline-flex items-center justify-center rounded-[var(--radius)] px-3 py-1.5 text-sm font-medium';

/** A modal confirm dialog on the native <dialog> element. Resolves true on confirm, false on cancel or Esc. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'm-auto w-full max-w-md rounded-[var(--radius)] border border-border bg-background p-0 text-foreground backdrop:bg-black/40';
    dialog.setAttribute('aria-labelledby', 'confirm-heading');

    const body = document.createElement('div');
    body.className = 'space-y-3 p-4';
    const h = document.createElement('h2');
    h.id = 'confirm-heading';
    h.className = 'text-lg font-semibold';
    h.textContent = opts.title;
    body.append(h);
    if (opts.message) {
      const p = document.createElement('p');
      p.className = 'text-sm';
      p.textContent = opts.message;
      body.append(p);
    }
    for (const g of opts.groups ?? []) {
      const section = document.createElement('div');
      const gh = document.createElement('p');
      gh.className = 'text-sm font-medium';
      gh.textContent = g.heading;
      const ul = document.createElement('ul');
      ul.className = 'ml-5 list-disc text-sm';
      for (const item of g.items) {
        const li = document.createElement('li');
        li.textContent = item;
        ul.append(li);
      }
      section.append(gh, ul);
      body.append(section);
    }

    const actions = document.createElement('div');
    actions.className = 'flex justify-end gap-2';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = `${BUTTON} border border-border bg-background hover:bg-muted`;
    cancel.textContent = opts.cancelLabel ?? 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = `${BUTTON} ${opts.destructive ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground'} hover:opacity-90`;
    ok.textContent = opts.confirmLabel ?? 'Confirm';
    actions.append(cancel, ok);
    body.append(actions);
    dialog.append(body);

    let result = false;
    ok.addEventListener('click', () => { result = true; dialog.close(); });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
