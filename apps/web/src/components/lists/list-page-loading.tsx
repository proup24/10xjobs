import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { ListSkeleton } from './list-skeleton';

/**
 * A list page while the server reads the URL's list, laid out as the page's first frame so
 * nothing jumps when it arrives: the heading, the source switch where the page puts it (beside
 * the heading on Social posts, under it on Indeed; the job board shows it only for some users,
 * so not here), then the list column: list tabs, the select row (a source select on the job
 * board and Indeed), the window tabs and skeleton rows (Applications: its status tabs and rows
 * only, `windowTabs` false). Whether a job is open is not known yet,
 * so the detail column stays an empty panel (below `md` it is hidden, as with no job).
 */
export function ListPageLoading({
  title,
  sourceSwitch,
  sourceSelect,
  windowTabs = true,
}: {
  title: string;
  sourceSwitch?: 'beside' | 'below';
  sourceSelect: boolean;
  /** The select row and the window tabs under the list tabs; Applications has neither. */
  windowTabs?: boolean;
}) {
  const switchPlaceholder = (
    <Skeleton data-testid="switch" className="h-8 w-60 max-w-full" />
  );
  return (
    <div className="flex flex-col gap-4">
      <div
        className={cn(
          sourceSwitch === 'beside' &&
            'flex flex-wrap items-center justify-between gap-2',
        )}
      >
        <h1 className="text-title-3">{title}</h1>
        {sourceSwitch === 'beside' && switchPlaceholder}
      </div>
      {sourceSwitch === 'below' && switchPlaceholder}
      <div className="flex flex-col gap-6 md:flex-row">
        <div className="flex flex-col gap-3 md:sticky md:top-0 md:-mt-4 md:max-h-svh md:w-96 md:shrink-0 md:self-start md:overflow-y-auto md:pt-4">
          <div className="flex flex-col gap-3">
            <Skeleton data-testid="list-tabs" className="h-8 w-full" />
            {windowTabs && (
              <>
                <div className="flex flex-wrap gap-2">
                  {sourceSelect && (
                    <Skeleton
                      data-testid="source-select"
                      className="h-8 w-36"
                    />
                  )}
                </div>
                <Skeleton data-testid="window-tabs" className="h-8 w-full" />
              </>
            )}
          </div>
          <ListSkeleton />
        </div>
        <div className="hidden min-w-0 flex-1 md:block" />
      </div>
    </div>
  );
}
