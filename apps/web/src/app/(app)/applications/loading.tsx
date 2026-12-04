import { ListPageLoading } from '@/components/lists/list-page-loading';

/** While the server reads the URL's status: the page heading, its status tabs and skeleton rows. */
export default function Loading() {
  return (
    <ListPageLoading
      title="Applications"
      sourceSelect={false}
      windowTabs={false}
    />
  );
}
