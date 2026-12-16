import {
  emptyRecord,
  type NormalizedRecord,
} from 'src/modules/ingest/normalize';
import type { FoldSource } from 'src/modules/ingest/normalize/role-fold';
import { describe, expect, it } from 'vitest';
import { foldReport, type FoldMeta } from './logic';

const body = (place: string, tech = 'Java') =>
  `We are hiring a senior ${tech} engineer to build payment systems. The role is based in ${place}. ` +
  'You will design services, review code, mentor teammates and own reliability of what you ship in production every single week of the year.';

const job = (place: string, tech = 'Java'): NormalizedRecord =>
  emptyRecord({
    kind: 'job',
    title: 'Senior Engineer',
    companyName: 'Acme',
    location: place,
    descriptionText: body(place, tech),
    postingUrl: 'https://example.com/jobs/1',
  });

const src = (id: string, record: NormalizedRecord): FoldSource => ({
  rawItemId: id,
  jobKey: `key-${id}`,
  record,
});

const metaOf = (...ids: string[]): Map<string, FoldMeta> =>
  new Map(ids.map((id) => [id, { jobId: `job-${id}` }]));

describe('foldReport', () => {
  it('folds one role posted in two places', () => {
    const report = foldReport(
      [src('a', job('Kenya')), src('b', job('Nigeria'))],
      metaOf('a', 'b'),
    );
    expect(report).toMatchObject({ jobsNow: 2, jobsAfter: 1, groups: 1 });
    expect(report.largest).toEqual([
      { company: 'Acme', title: 'Senior Engineer', size: 2 },
    ]);
    expect(report.stillSplit).toEqual([]);
  });

  it('names the block fields that differ in splitBy', () => {
    const report = foldReport(
      [
        src('a', { ...job('Kenya'), workplaceType: 'remote' }),
        src('b', { ...job('Kenya'), workplaceType: 'hybrid' }),
      ],
      metaOf('a', 'b'),
    );
    expect(report.stillSplit[0].splitBy).toBe('workplaceType');
  });

  it('lists same-title roles that still differ, with the differing words', () => {
    const report = foldReport(
      [src('a', job('Kenya', 'Java')), src('b', job('Kenya', 'Go'))],
      metaOf('a', 'b'),
    );
    expect(report).toMatchObject({ jobsNow: 2, jobsAfter: 2, groups: 0 });
    expect(report.stillSplit).toHaveLength(1);
    expect(report.stillSplit[0]).toMatchObject({
      company: 'Acme',
      title: 'Senior Engineer',
      variants: 2,
    });
    expect(report.stillSplit[0].splitBy).toBe('text');
    expect(report.stillSplit[0].diffSample).toContain('A:Java');
    expect(report.stillSplit[0].diffSample).toContain('B:Go');
  });
});
