import { MatchesPage, type SearchParams } from '../matches-page';

export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  return MatchesPage({ scope: 'indeed', searchParams });
}
