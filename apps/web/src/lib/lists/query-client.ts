import { QueryClient } from '@tanstack/react-query';
import { cache } from 'react';

/** One list read stays fresh for 30 s; a focused window refetches what went stale. */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: true },
    },
  });
}

/** One client per server request, for server components that prefetch. */
export const getServerQueryClient = cache(makeQueryClient);
