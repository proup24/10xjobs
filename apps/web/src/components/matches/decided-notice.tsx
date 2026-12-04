'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { TextLink } from '@/components/ui/text';
import type { MatchRow } from '@/lib/matches/group';
import { decidedJobKey } from '@/lib/lists/keys';
import { decidedJobHref, groupDecisionJob } from '@/lib/matches/selected';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

/** True when the user has decided on the job (a row carries its group's decision). */
export const isDecided = (rows: MatchRow[] | null) =>
  Boolean(rows?.some((r) => r.decisionStatus != null));

/**
 * A decided job opened in place (the browser's Back to its `?job=` link, after the decision):
 * the page's first load would have sent it to Applications, so it says where the job lives now
 * instead of offering the decisions again. The link names the copy of a linked group that holds
 * the decision once that read answers (the decided row's own job until then).
 */
export function DecidedNotice({ rows }: { rows: MatchRow[] }) {
  const [supabase] = useState(createSupabaseBrowserClient);
  const jobId = rows.find((r) => r.decisionStatus != null)?.jobId ?? '';
  // Everything the read uses is in its key; any decision invalidates it (invalidateAfterDecision).
  const { data } = useQuery({
    queryKey: decidedJobKey(jobId),
    queryFn: () => groupDecisionJob(supabase, jobId),
    enabled: jobId !== '',
  });
  return (
    <Alert>
      <AlertTitle>You already decided on this job</AlertTitle>
      <AlertDescription>
        <TextLink href={decidedJobHref(rows, data) ?? '/applications'}>
          See it in Applications
        </TextLink>
      </AlertDescription>
    </Alert>
  );
}
