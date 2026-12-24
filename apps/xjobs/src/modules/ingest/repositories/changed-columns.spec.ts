import { describe, expect, it } from 'vitest';
import { changedColumns, JOB_JSON_COLUMNS } from './changed-columns';

const t1 = new Date('2026-12-01T10:00:00.000Z');
const t2 = new Date('2026-12-01T11:00:00.000Z');
const none: ReadonlySet<string> = new Set();

describe('changedColumns', () => {
  it('returns nothing when every value is equal', () => {
    const row = {
      title: 'Engineer',
      salary: 10,
      remote: true,
      note: null,
      tags: ['a', 'b'],
      lastSeenAt: t1,
    };
    expect(
      changedColumns(row, { ...row, lastSeenAt: new Date(t1.getTime()) }, none),
    ).toEqual({});
  });

  it('returns only lastSeenAt when only the seen time moved', () => {
    const stored = { title: 'Engineer', note: null, lastSeenAt: t1 };
    expect(changedColumns(stored, { ...stored, lastSeenAt: t2 }, none)).toEqual(
      { lastSeenAt: t2 },
    );
  });

  it('compares dates by time, not identity', () => {
    expect(
      changedColumns({ at: t1 }, { at: new Date(t1.getTime()) }, none),
    ).toEqual({});
  });

  it('null and empty string differ', () => {
    expect(
      changedColumns(
        { descriptionText: null as string | null },
        { descriptionText: '' },
        none,
      ),
    ).toEqual({ descriptionText: '' });
  });

  it('jsonb values with different key order are unchanged', () => {
    expect(
      changedColumns(
        { fieldSources: { a: 1, b: { c: 2, d: 3 } } },
        { fieldSources: { b: { d: 3, c: 2 }, a: 1 } },
        JOB_JSON_COLUMNS,
      ),
    ).toEqual({});
  });

  it('an undefined object property equals a missing key', () => {
    expect(
      changedColumns(
        { places: [{ city: 'Rabat' }] as unknown },
        { places: [{ city: 'Rabat', state: undefined }] as unknown },
        JOB_JSON_COLUMNS,
      ),
    ).toEqual({});
  });

  it('array order in jsonb matters', () => {
    const a = { city: 'Rabat' };
    const b = { city: 'Fes' };
    expect(
      changedColumns({ places: [a, b] }, { places: [b, a] }, JOB_JSON_COLUMNS),
    ).toEqual({ places: [b, a] });
  });

  it('a json column going from null to a value is changed', () => {
    expect(
      changedColumns(
        { places: null as unknown },
        { places: [] as unknown },
        JOB_JSON_COLUMNS,
      ),
    ).toEqual({ places: [] });
  });

  it('a key whose next value is undefined is not sent', () => {
    expect(
      changedColumns(
        { title: 'a', note: 'x' },
        { title: undefined, note: 'y' },
        none,
      ),
    ).toEqual({ note: 'y' });
  });

  it('an unknown value type counts as changed', () => {
    const buf = Buffer.from('x');
    expect(
      changedColumns({ blob: Buffer.from('x') }, { blob: buf }, none),
    ).toEqual({ blob: buf });
  });
});
