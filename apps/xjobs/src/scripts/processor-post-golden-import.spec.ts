import { describe, expect, it } from 'vitest';
import sample from 'src/modules/ingest/normalize/posts/sample/sample.json';
import type { PostGoldenCase } from 'src/modules/processor/golden/posts/golden-posts';
import { addArgs, appendPosts } from './processor-post-golden-import';

const payload = (sample as { payload: Record<string, unknown> }[])[0].payload;

const existing: PostGoldenCase = {
  rawItemId: 'raw-1',
  sources: [],
  verdict: { value: 'junk', reason: 'funnel', reviewed: true },
  roles: [],
  note: 'owner note',
};

describe('processor-post-golden-import --add', () => {
  it('reads every post job id after --add', () => {
    expect(addArgs(['--add', 'a', '--add', 'b'])).toEqual(['a', 'b']);
    expect(addArgs([])).toEqual([]);
    expect(() => addArgs(['--add'])).toThrow('--add needs a post job id');
  });

  it('appends an unreviewed hiring case and leaves existing cases as they are', () => {
    const { cases, added, skipped } = appendPosts(
      [existing],
      [{ jobId: 'job-2', rawItemId: 'raw-2', payload }],
    );
    expect(cases[0]).toBe(existing);
    expect(cases[1]).toMatchObject({
      rawItemId: 'raw-2',
      verdict: { value: 'hiring', reason: 'hiring', reviewed: false },
      roles: [],
      note: 'added from post job job-2',
    });
    expect(cases[1].sources).toHaveLength(1);
    expect(added).toEqual(['job-2']);
    expect(skipped).toEqual([]);
  });

  it('skips a raw item already in the file', () => {
    const { cases, skipped } = appendPosts(
      [existing],
      [
        { jobId: 'job-1', rawItemId: 'raw-1', payload },
        { jobId: 'job-2', rawItemId: 'raw-2', payload },
        { jobId: 'job-2b', rawItemId: 'raw-2', payload },
      ],
    );
    expect(cases.map((c) => c.rawItemId)).toEqual(['raw-1', 'raw-2']);
    expect(skipped).toEqual(['job-1', 'job-2b']);
  });
});
