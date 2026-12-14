import type { MatchedJob } from '@/lib/matches/group';
import { MatchRowLink } from './match-row';

/** The jobs of the current tab and filters, newest posted first. */
export function MatchList({
  jobs,
  hrefFor,
  onOpen,
  selectedJob,
  now,
  showProfiles,
  profileLabels,
  techLabel,
  label = 'Matches',
}: {
  jobs: MatchedJob[];
  hrefFor: (jobId: string) => string;
  /** Opens a job in place on a plain click. */
  onOpen?: (jobId: string) => void;
  selectedJob: string | null;
  now: Date;
  showProfiles: boolean;
  profileLabels: Record<string, string>;
  techLabel?: (code: string) => string;
  /** The list's accessible name. */
  label?: string;
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {jobs.map((job) => (
        <li key={job.jobId}>
          <MatchRowLink
            job={job}
            href={hrefFor(job.jobId)}
            onOpen={onOpen && (() => onOpen(job.jobId))}
            selected={job.jobId === selectedJob}
            now={now}
            showProfiles={showProfiles}
            profileLabels={profileLabels}
            techLabel={techLabel}
          />
        </li>
      ))}
    </ul>
  );
}
