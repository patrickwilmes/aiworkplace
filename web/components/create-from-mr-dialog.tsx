import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { effectiveStatuses, SettingsResponse, type WorkItemStatus } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';

/** A modal on the native <dialog> element: pick the Status a Work Item adopted from a Merge Request starts in. */
export function CreateFromMergeRequestDialog({ title, pending, onCreate, onCancel }: {
  title: string;
  pending: boolean;
  onCreate: (status: WorkItemStatus) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  const [status, setStatus] = useState<WorkItemStatus>('In review');
  const statuses = effectiveStatuses(settings.data?.awaitingDeployEnabled ?? false).filter((s) => s !== 'Inbox' && s !== 'Archived');

  useEffect(() => { ref.current?.showModal(); }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="create-from-mr-heading"
      onClose={onCancel}
      className="m-auto w-full max-w-md rounded-[var(--radius)] border border-border bg-background p-0 text-foreground backdrop:bg-black/40"
    >
      <div className="space-y-3 p-4">
        <h2 id="create-from-mr-heading" className="text-lg font-semibold">Create Work Item</h2>
        <p className="text-sm">{title}</p>
        <label className="block space-y-1 text-sm font-medium">
          Status
          <Select value={status} onChange={(e) => setStatus(e.target.value as WorkItemStatus)}>
            {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => ref.current?.close()}>Cancel</Button>
          <Button onClick={() => onCreate(status)} disabled={pending}>Create</Button>
        </div>
      </div>
    </dialog>
  );
}
