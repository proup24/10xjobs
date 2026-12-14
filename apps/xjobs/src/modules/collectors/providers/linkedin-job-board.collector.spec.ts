import { Channel } from 'src/common/enums';
import type { SegmentSearch } from '../types/collector';
import type { ApifyActorProvider } from './apify/apify.provider';
import { LinkedinJobBoardCollector } from './linkedin-job-board.collector';

const member = (id: string) => ({
  id,
  keyword: `kw ${id}`,
  params: { location: 'emea', workType: '2' },
});

const segment: SegmentSearch = {
  channel: Channel.LINKEDIN_JOB_BOARD,
  segmentKey: 'emea|2',
  since: new Date('2026-12-14T09:17:00Z'),
  until: new Date('2026-12-14T10:17:00Z'),
  queries: [member('a'), member('b')],
};

describe('LinkedinJobBoardCollector.resultFrom', () => {
  it('resultFrom gives every member every item, ranked by dataset order', () => {
    const collector = new LinkedinJobBoardCollector(
      {} as unknown as ApifyActorProvider,
    );
    const items = [{ id: 'j1' }, { id: 'j2' }, { id: 'j3' }];
    const ranked = items.map((payload, i) => ({ rank: i + 1, payload }));

    const result = collector.resultFrom(segment, {
      items,
      costUsd: 0.003,
      runId: 'run1',
      statusMessage: null,
    });

    expect(result.itemsByQuery).toEqual(
      new Map([
        ['a', ranked],
        ['b', ranked],
      ]),
    );
    expect(result).toMatchObject({
      fetched: 3,
      unattributed: [],
      truncatedQueryIds: [],
      source: {
        actor: 'harvestapi/linkedin-job-search',
        apifyRunId: 'run1',
      },
    });
  });
});
