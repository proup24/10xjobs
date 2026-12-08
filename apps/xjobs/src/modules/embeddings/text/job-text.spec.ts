import { chunkJob, textHash } from './job-text';

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const HEADER = 'Senior AI Engineer — Acme (Remote)';
const job = {
  title: 'Senior AI Engineer',
  companyName: 'Acme',
  location: 'Remote',
  descriptionText: Array.from({ length: 1000 }, (_, i) => `w${i}`).join(' '),
};
const opts = { mode: 'chunk', chunkTokens: 300, overlapTokens: 50 } as const;

describe('chunkJob', () => {
  it('chunks a long description under the token limit with shared overlap', () => {
    const chunks = chunkJob(job, words, opts);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.startsWith(HEADER)).toBe(true);
      expect(words(c)).toBeLessThanOrEqual(300);
    }
    const body = (c: string) => c.slice(HEADER.length).trim().split(/\s+/);
    for (let i = 0; i + 1 < chunks.length; i++) {
      expect(body(chunks[i]).slice(-50)).toEqual(
        body(chunks[i + 1]).slice(0, 50),
      );
    }
    expect(chunks.at(-1)).toContain('w999');
  });

  it('still advances by half a window when the header leaves room for less than the overlap', () => {
    // A 290-word header leaves 10 words a window: each step is 5 words, not 1.
    const title = Array.from({ length: 287 }, (_, i) => `t${i}`).join(' ');
    const chunks = chunkJob({ ...job, title }, words, opts);
    expect(chunks.length).toBeLessThanOrEqual(200);
    for (const c of chunks) expect(words(c)).toBeLessThanOrEqual(300);
    expect(chunks.at(-1)).toContain('w999');
  });

  it('returns the header alone without a description', () => {
    expect(chunkJob({ ...job, descriptionText: null }, words, opts)).toEqual([
      HEADER,
    ]);
  });

  it('returns one empty string when every field is missing', () => {
    const empty = {
      title: null,
      companyName: null,
      location: null,
      descriptionText: null,
    };
    expect(chunkJob(empty, words, opts)).toEqual(['']);
  });

  it('returns one string in truncate mode', () => {
    expect(chunkJob(job, words, { ...opts, mode: 'truncate' })).toHaveLength(1);
  });
});

describe('textHash', () => {
  it('separates parts', () => {
    expect(textHash(['a', 'b'])).not.toBe(textHash(['ab']));
    expect(textHash(['a', 'b'])).toBe(textHash(['a', 'b']));
  });
});
