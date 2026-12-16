import { emptyRecord, type NormalizedRecord } from '.';
import {
  foldBlockKey,
  foldComponents,
  MIN_FOLD_TEXT,
  ownPlaceWords,
  type FoldSource,
} from './role-fold';

const body = (place: string, tech = 'Java') =>
  `We are hiring a senior ${tech} engineer to build payment systems. The role is based in ${place}. ` +
  'You will design services, review code, mentor teammates and own reliability of what you ship in production every single week of the year.';

const job = (overrides: Partial<NormalizedRecord> = {}): NormalizedRecord =>
  emptyRecord({
    title: 'Senior Engineer',
    companyName: 'Acme',
    location: 'Kenya',
    descriptionText: body('Kenya'),
    ...overrides,
    kind: overrides.kind ?? 'job',
    postingUrl: overrides.postingUrl ?? 'https://example.com/jobs/1',
  });

const src = (
  id: string,
  record: NormalizedRecord,
  jobKey = `key-${id}`,
): FoldSource => ({ rawItemId: id, jobKey, record });

const salary = (min: number, currency = 'USD') => ({
  text: null,
  min,
  max: 200,
  currency,
  period: 'year',
  providedByEmployer: null,
});

describe('ownPlaceWords', () => {
  it('adds the bare place for an area name', () => {
    const words = ownPlaceWords(
      job({ location: 'Greater Montreal Metropolitan Area' }),
    );
    expect(words).toContain('Greater Montreal Metropolitan Area');
    expect(words).toContain('Montreal');
  });

  it('takes comma parts, city and state', () => {
    expect(
      ownPlaceWords(job({ location: 'Gdynia, Pomorskie, Poland' })),
    ).toEqual(['Gdynia', 'Pomorskie', 'Poland']);
    expect(
      ownPlaceWords(job({ location: 'Austin', city: 'Austin', state: 'TX' })),
    ).toEqual(['Austin', 'TX']);
  });

  it('drops Remote, one-letter parts and arrangement words', () => {
    expect(
      ownPlaceWords(job({ location: 'Remote, X, Hybrid, On-site, Berlin' })),
    ).toEqual(['Berlin']);
  });
});

describe('foldComponents', () => {
  it('folds a pair that differs only by place', () => {
    const a = src('a', job());
    const b = src(
      'b',
      job({ location: 'Canada', descriptionText: body('Canada') }),
    );
    expect(foldBlockKey(a.record)).toBe(foldBlockKey(b.record));
    expect(foldComponents([a, b])).toEqual([['a', 'b']]);
  });

  it('blanks the whole block place words in the text', () => {
    const text = (place: string) =>
      body(place) + ' We have offices in Austin and Boston.';
    const a = src(
      'a',
      job({ location: 'Austin, TX', descriptionText: text('Austin') }),
    );
    const b = src(
      'b',
      job({ location: 'Boston, MA', descriptionText: text('Boston') }),
    );
    expect(foldComponents([a, b])).toEqual([['a', 'b']]);
  });

  it('blanks own places in the title for the block key', () => {
    const a = job({ title: 'Engineer – Austin', location: 'Austin, TX' });
    const b = job({ title: 'Engineer – Boston', location: 'Boston, MA' });
    expect(foldBlockKey(a)).toBe(foldBlockKey(b));
  });

  it.each([
    ['salary min', { salary: salary(100) }, { salary: salary(120) }],
    [
      'salary currency',
      { salary: salary(100) },
      { salary: salary(100, 'EUR') },
    ],
    ['workplaceType', { workplaceType: 'remote' }, { workplaceType: 'hybrid' }],
    [
      'employmentType',
      { employmentType: 'Full-time' },
      { employmentType: 'Contract' },
    ],
    ['contractType', { contractType: 'permanent' }, { contractType: 'fixed' }],
    [
      'experienceLevel',
      { experienceLevel: 'Senior' },
      { experienceLevel: 'Mid' },
    ],
  ] as const)('keeps roles apart when %s differs', (_name, x, y) => {
    const a = src('a', job(x as Partial<NormalizedRecord>));
    const b = src('b', job(y as Partial<NormalizedRecord>));
    expect(foldBlockKey(a.record)).not.toBe(foldBlockKey(b.record));
    expect(foldComponents([a, b])).toEqual([['a'], ['b']]);
  });

  it('keeps roles apart when a non-place word differs', () => {
    const a = src('a', job({ descriptionText: body('Kenya', 'Java') }));
    const b = src('b', job({ descriptionText: body('Kenya', 'Go') }));
    expect(foldComponents([a, b])).toEqual([['a'], ['b']]);
  });

  it('does not fold a short description, but it joins by jobKey', () => {
    const short = job({ descriptionText: 'x'.repeat(MIN_FOLD_TEXT - 1) });
    expect(foldBlockKey(short)).toBeNull();
    expect(
      foldBlockKey(job({ descriptionText: 'x'.repeat(MIN_FOLD_TEXT) })),
    ).not.toBeNull();
    const a = src('a', short, 'same');
    const b = src('b', short, 'other');
    const c = src('c', short, 'same');
    expect(foldComponents([a, b, c])).toEqual([['a', 'c'], ['b']]);
  });

  it('never folds a post or a company-less job', () => {
    expect(foldBlockKey(job({ kind: 'post' }))).toBeNull();
    expect(foldBlockKey(job({ companyName: null }))).toBeNull();
  });

  it('joins sources with one jobKey across different blocks', () => {
    const a = src('a', job({ companyName: 'Acme' }), 'k');
    const b = src('b', job({ companyName: 'Other' }), 'k');
    expect(foldComponents([a, b])).toEqual([['a', 'b']]);
  });

  it('is independent of input order', () => {
    const sources = [
      src('c', job({ location: 'Canada', descriptionText: body('Canada') })),
      src('a', job()),
      src('b', job({ descriptionText: body('Kenya', 'Go') })),
      src('d', job({ companyName: 'Other' })),
    ];
    const expected = foldComponents(sources);
    expect(expected).toEqual([['a', 'c'], ['b'], ['d']]);
    expect(foldComponents([...sources].reverse())).toEqual(expected);
    expect(
      foldComponents([sources[1], sources[3], sources[0], sources[2]]),
    ).toEqual(expected);
  });

  it('still folds when a city is also a plain word in the text', () => {
    const text = (place: string) =>
      body(place) + ' Reading code is part of the job.';
    const a = src(
      'a',
      job({ location: 'Reading', descriptionText: text('Reading') }),
    );
    const b = src(
      'b',
      job({ location: 'Leeds', descriptionText: text('Leeds') }),
    );
    expect(foldComponents([a, b])).toEqual([['a', 'b']]);
  });
});
