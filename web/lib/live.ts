import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AgendaStatus, FinishedAgenda, SseEvent } from '@shared/schemas';
import { needsToast, type FinishedPullResult } from '@shared/ollamaModels';
import { z } from 'zod';
import { apiGet } from './api';
import { useToast } from '@/components/toasts';

const FinishedPull = z.object({ id: z.string(), model: z.string(), ok: z.boolean(), error: z.string().optional() });
const PullStatus = z.object({ finished: FinishedPull.nullable() });
const AGENDA_STATUS_URL = '/api/daily-agenda/status';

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
    const announceAgenda = (r: FinishedAgenda) => {
      toasted.add(r.id);
      if (r.ok) toast('success', 'Daily Agenda is ready');
      else toast('error', `Daily Agenda failed: ${r.error ?? 'unknown error'}`);
    };
    const checkMissed = async (firstLoad = false) => {
      const status = await apiGet('/api/ollama/pull', PullStatus).catch(() => null);
      const finished = status?.finished;
      if (needsToast(finished, toasted)) {
        if (firstLoad) toasted.add(finished.id);
        else announce(finished);
      }
      const agenda = await apiGet(AGENDA_STATUS_URL, AgendaStatus).catch(() => null);
      const agendaDone = agenda?.finished;
      if (needsToast(agendaDone, toasted)) {
        if (firstLoad) toasted.add(agendaDone.id);
        else announceAgenda(agendaDone);
      }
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
        if (parsed.data.type === 'daily-agenda-finished') {
          const r = FinishedAgenda.safeParse(parsed.data.data);
          if (r.success && needsToast(r.data, toasted)) announceAgenda(r.data);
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
