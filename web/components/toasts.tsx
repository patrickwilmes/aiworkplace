import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export interface Toast {
  id: number;
  kind: 'success' | 'error';
  message: string;
}

const AUTO_DISMISS_MS = 6000;
const ToastContext = createContext<(kind: Toast['kind'], message: string) => void>(() => {});

/** Shows a toast from anywhere under <ToastHost>. */
export const useToast = () => useContext(ToastContext);

let nextId = 1;

function ToastItem({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, AUTO_DISMISS_MS);
    return () => clearTimeout(t);
  }, [onClose]);
  const tone = toast.kind === 'error' ? 'border-destructive' : 'border-border';
  return (
    <div role={toast.kind === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-[var(--radius)] border ${tone} bg-background px-3 py-2 text-sm shadow`}>
      <span className="flex-1">{toast.message}</span>
      <button type="button" aria-label="Dismiss notification" onClick={onClose} className="px-1 text-muted-foreground hover:text-foreground">×</button>
    </div>
  );
}

/** Mount once in the root layout: stacks toasts in a corner, announced to assistive tech. */
export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((kind: Toast['kind'], message: string) => setToasts((t) => [...t, { id: nextId++, kind, message }]), []);
  const close = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 left-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((t) => <ToastItem key={t.id} toast={t} onClose={() => close(t.id)} />)}
      </div>
    </ToastContext.Provider>
  );
}
