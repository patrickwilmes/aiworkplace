import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SseEvent } from '@shared/schemas';

/** Subscribes to server change notifications and invalidates cached queries. */
export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (m) => {
      const parsed = SseEvent.safeParse(JSON.parse(m.data));
      if (parsed.success && parsed.data.type !== 'hello') void qc.invalidateQueries();
    };
    return () => es.close();
  }, [qc]);
}
