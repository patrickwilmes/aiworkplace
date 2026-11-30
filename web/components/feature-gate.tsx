import type { ReactNode } from 'react';
import type { Feature } from '@shared/schemas';
import { Link } from '@tanstack/react-router';
import { useFeature } from '@/lib/setup';

/** Renders children when the feature is usable; otherwise an inline explanation in its place. */
export function FeatureGate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const { available, reason } = useFeature(feature);
  if (available) return <>{children}</>;
  return (
    <p role="status" className="rounded-[var(--radius)] border border-dashed border-border p-3 text-sm text-muted-foreground">
      {reason} <Link to="/setup" className="underline">See Setup</Link>
    </p>
  );
}
