import { ListPageLoading } from '@/components/lists/list-page-loading';

/** While the server reads the job board's list: the page heading and skeletons. */
export default function Loading() {
  return <ListPageLoading title="Matches" sourceSelect />;
}
