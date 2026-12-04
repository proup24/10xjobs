import { DetailSkeleton } from './detail-skeleton';
import { ListSkeleton } from './list-skeleton';

/** A list page while the server reads the URL's list: its heading, and skeletons in its two columns. */
export function ListPageLoading({ title }: { title: string }) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-title-3">{title}</h1>
      <div className="flex flex-col gap-6 md:flex-row">
        <div className="flex flex-col gap-3 md:w-96 md:shrink-0">
          <ListSkeleton />
        </div>
        <div className="hidden min-w-0 flex-1 md:block">
          <DetailSkeleton />
        </div>
      </div>
    </div>
  );
}
