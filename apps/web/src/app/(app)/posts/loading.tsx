import { ListPageLoading } from '@/components/lists/list-page-loading';

/** While the server reads the URL's list: the page heading, and skeletons in its two columns. */
export default function Loading() {
  return <ListPageLoading title="Social posts" />;
}
