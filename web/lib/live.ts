import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SseEvent } from '@shared/schemas';

/**
 * Subscribes to server change notifications and invalidates cached queries. The connection is
 * only open while the tab is visible: the server polls git for changes only while someone is
 * connected, so a hidden tab costs nothing. On return it reconnects and refreshes once.
 */
export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    let es: EventSource | null = null;
    const open = () => {
      if (es) return;
      es = new EventSource('/api/events');
      es.onmessage = (m) => {
        const parsed = SseEvent.safeParse(JSON.parse(m.data));
        if (parsed.success && parsed.data.type !== 'hello') void qc.invalidateQueries();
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
      } else close();
    };
    if (document.visibilityState === 'visible') open();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      close();
    };
  }, [qc]);
}
