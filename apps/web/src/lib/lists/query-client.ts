import { QueryClient } from '@tanstack/react-query';
import { cache } from 'react';

/**
 * One list read stays fresh for 30 s; a focused window refetches what went stale. A failed read
 * retries once, so its error shows in about a second instead of after three retries (~7 s).
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: 1 },
    },
  });
}

/** One client per server request, for server components that prefetch. */
export const getServerQueryClient = cache(makeQueryClient);
