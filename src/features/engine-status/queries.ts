import { useQuery } from '@tanstack/react-query';

import { fetchEngineStatus } from './api';

/** Query key for the Git engine availability snapshot. */
export const engineStatusQueryKey = ['engine-status'] as const;

/** Reads the availability of the Git engines used by the application. */
export function useEngineStatus() {
  return useQuery({
    queryKey: engineStatusQueryKey,
    queryFn: fetchEngineStatus,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
