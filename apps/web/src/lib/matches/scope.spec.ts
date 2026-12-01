import { describe, expect, it } from 'vitest';
import { inScope } from './scope';

const job = (...channels: string[]) => ({ channels });

describe('inScope', () => {
  it('a LinkedIn-only job is board, not indeed', () => {
    expect(inScope(job('LINKEDIN_JOB_BOARD'), 'board')).toBe(true);
    expect(inScope(job('LINKEDIN_JOB_BOARD'), 'indeed')).toBe(false);
  });

  it('an Indeed-only job is indeed, not board', () => {
    expect(inScope(job('INDEED'), 'indeed')).toBe(true);
    expect(inScope(job('INDEED'), 'board')).toBe(false);
  });

  it('lists a shared job in both tabs', () => {
    const shared = job('LINKEDIN_JOB_BOARD', 'INDEED');
    expect(inScope(shared, 'board')).toBe(true);
    expect(inScope(shared, 'indeed')).toBe(true);
  });

  it('a Greenhouse or Ashby job is board', () => {
    expect(inScope(job('GREEN_HOUSE'), 'board')).toBe(true);
    expect(inScope(job('ASHBY'), 'board')).toBe(true);
    expect(inScope(job('ASHBY'), 'indeed')).toBe(false);
  });

  it('a trial actor channel is board', () => {
    expect(inScope(job('LINKEDIN_JOB_BOARD_CHEAP'), 'board')).toBe(true);
    expect(inScope(job('LINKEDIN_JOB_BOARD_BEBITY'), 'board')).toBe(true);
  });
});
