import { useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { SettingsResponse } from '@shared/schemas';
import { apiGet } from '@/lib/api';
import { Button } from '@/components/ui/button';

export function DailyAgendaPage() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  if (settings.isPending) return <p role="status" className="text-muted-foreground">Loading…</p>;
  if (!settings.data?.dailyAgendaEnabled) return <Navigate to="/" replace />;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">Daily Agenda</h1>
      <Button type="button">Generate Daily Agenda</Button>
    </div>
  );
}
