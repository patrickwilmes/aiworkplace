import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SseEvent } from '@shared/schemas';
import { needsToast, type FinishedPullResult } from '@shared/ollamaModels';
import { z } from 'zod';
import { apiGet } from './api';
import { useToast } from '@/components/toasts';

const FinishedPull = z.object({ id: z.string(), model: z.string(), ok: z.boolean(), error: z.string().optional() });
const PullStatus = z.object({ finished: FinishedPull.nullable() });

/**
 * Subscribes to server change notifications and invalidates cached queries. The connection is
 * only open while the tab is visible: the server polls git for changes only while someone is
 * connected, so a hidden tab costs nothing. On return it reconnects and refreshes once.
 */
export function useLiveUpdates() {
  const qc = useQueryClient();
  const toast = useToast();
  useEffect(() => {
    // Ids already toasted live in memory only, so a reload never replays an old result.
    const toasted = new Set<string>();
    const announce = (r: FinishedPullResult) => {
      toasted.add(r.id);
      if (r.ok) toast('success', `Model ${r.model} is ready`);
      else toast('error', `Installing ${r.model} failed: ${r.error ?? 'unknown error'}`);
    };
    const checkMissed = async (firstLoad = false) => {
      const status = await apiGet('/api/ollama/pull', PullStatus).catch(() => null);
      const finished = status?.finished;
      if (!needsToast(finished, toasted)) return;
      if (firstLoad) toasted.add(finished.id);
      else announce(finished);
    };
    let es: EventSource | null = null;
    const open = () => {
      if (es) return;
      es = new EventSource('/api/events');
      es.onmessage = (m) => {
        const parsed = SseEvent.safeParse(JSON.parse(m.data));
        if (!parsed.success || parsed.data.type === 'hello') return;
        if (parsed.data.type === 'ollama-pull-finished') {
          const r = FinishedPull.safeParse(parsed.data.data);
          if (r.success && needsToast(r.data, toasted)) announce(r.data);
        }
        void qc.invalidateQueries();
      };
    };
    const close = () => {
      es?.close();
      es = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        open();
        void qc.invalidateQueries();
        void checkMissed();
      } else close();
    };
    if (document.visibilityState === 'visible') {
      open();
      void checkMissed(true);
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      close();
    };
  }, [qc, toast]);
}
