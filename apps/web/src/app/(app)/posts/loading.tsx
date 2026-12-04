import { DetailSkeleton } from '@/components/lists/detail-skeleton';
import { ListSkeleton } from '@/components/lists/list-skeleton';

/** While the server reads the URL's list: the page heading, and skeletons in its two columns. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-title-3">Social posts</h1>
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
