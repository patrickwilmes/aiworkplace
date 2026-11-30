import { useQuery } from '@tanstack/react-query';
import { SetupResponse, type Feature } from '@shared/schemas';
import { apiGet } from './api';

export function useSetup() {
  return useQuery({ queryKey: ['setup'], queryFn: () => apiGet('/api/setup', SetupResponse), staleTime: 30_000 });
}

/** Availability of one feature, with the inline explanation to show where it would appear. */
export function useFeature(feature: Feature) {
  const { data } = useSetup();
  const f = data?.features.find((x) => x.feature === feature);
  return { available: f?.available ?? true, reason: f?.reason ?? null, loaded: !!data };
}
