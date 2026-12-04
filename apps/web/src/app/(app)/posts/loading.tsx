import { ListPageLoading } from '@/components/lists/list-page-loading';

/** While the server reads the URL's list: the page's first frame, in skeletons. */
export default function Loading() {
  return (
    <ListPageLoading
      title="Social posts"
      sourceSwitch="beside"
      sourceSelect={false}
    />
  );
}
