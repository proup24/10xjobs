import { RETENTION } from 'src/modules/retention/config/retention.config';
import { defaultSince } from './since';

describe('defaultSince', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const floor = new Date(now.getTime() - RETENTION.windowDays * 86_400_000);

  it('is null with no trial batch', () => {
    expect(defaultSince(null, now)).toBeNull();
  });

  it('keeps a first batch inside the retention window', () => {
    const first = new Date('2026-12-01T00:00:00Z');
    expect(defaultSince(first, now)).toEqual(first);
  });

  it('clamps an older first batch to the start of the window', () => {
    expect(defaultSince(new Date('2026-10-01T00:00:00Z'), now)).toEqual(floor);
  });
});
