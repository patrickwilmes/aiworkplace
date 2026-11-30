import type { ReactNode } from 'react';
import type { DiffFile, DiffHunk } from '@shared/schemas';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const statusVariant = { added: 'success', deleted: 'destructive', modified: 'outline', renamed: 'outline' } as const;

const rowClass = { add: 'bg-success/15', del: 'bg-destructive/15', ctx: '', meta: 'text-muted-foreground italic' } as const;
const sign = { add: '+', del: '-', ctx: ' ', meta: '\\' } as const;

export function Hunk({ hunk, actions }: { hunk: DiffHunk; actions?: ReactNode }) {
  return (
    <div className="border-t border-border first:border-t-0">
      <div className="flex items-center justify-between bg-muted px-3 py-1 font-mono text-xs text-muted-foreground">
        <span className="truncate">{hunk.header}</span>
        {actions}
      </div>
      <table className="w-full border-collapse font-mono text-xs">
        <tbody>
          {hunk.lines.map((l, i) => (
            <tr key={i} className={rowClass[l.type]}>
              <td className="w-10 select-none px-2 text-right text-muted-foreground">{l.oldNo ?? ''}</td>
              <td className="w-10 select-none px-2 text-right text-muted-foreground">{l.newNo ?? ''}</td>
              <td className="w-4 select-none px-1">{sign[l.type]}</td>
              <td className="whitespace-pre-wrap break-all pr-3">{l.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FileDiff({
  file, defaultOpen = true, headerActions, hunkActions,
}: {
  file: DiffFile;
  defaultOpen?: boolean;
  headerActions?: ReactNode;
  hunkActions?: (hunk: DiffHunk) => ReactNode;
}) {
  return (
    <details open={defaultOpen} className="rounded-[var(--radius)] border border-border">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className="font-mono">{file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}</span>
        <Badge variant={statusVariant[file.status]}>{file.status}</Badge>
        {file.binary && <Badge variant="outline">binary</Badge>}
        <span className="text-xs text-success">+{file.additions}</span>
        <span className="text-xs text-destructive">−{file.deletions}</span>
        <span className="flex-1" />
        {headerActions}
      </summary>
      {file.hunks.length === 0 ? (
        <p className="border-t border-border px-3 py-2 text-sm text-muted-foreground">
          {file.binary ? 'Binary file: no text diff.' : 'No content changes (rename or mode change).'}
        </p>
      ) : (
        <div className={cn('overflow-x-auto border-t border-border')}>
          {file.hunks.map((h) => <Hunk key={h.id} hunk={h} actions={hunkActions?.(h)} />)}
        </div>
      )}
    </details>
  );
}
