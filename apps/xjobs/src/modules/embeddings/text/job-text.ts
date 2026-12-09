import { createHash } from 'node:crypto';

export interface JobTextInput {
  title: string | null;
  companyName: string | null;
  location: string | null;
  descriptionText: string | null;
}

export interface ChunkOptions {
  mode: 'chunk' | 'truncate';
  chunkTokens: number;
  overlapTokens: number;
}

/** `title — companyName (location)`, missing parts dropped. */
function header(job: JobTextInput): string {
  const base = [job.title, job.companyName]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part)
    .join(' — ');
  const location = job.location?.trim();
  return [base, location ? `(${location})` : ''].filter(Boolean).join(' ');
}

function withHeader(head: string, body: string): string {
  return head ? `${head}\n${body}` : body;
}

/**
 * The texts to embed for one job. `truncate` gives one string and leaves the cut to the
 * model. `chunk` splits the description on whitespace into windows that, with the header,
 * fit `chunkTokens`; consecutive windows share `overlapTokens` words, at most half a
 * window.
 */
export function chunkJob(
  job: JobTextInput,
  countTokens: (text: string) => number,
  opts: ChunkOptions,
): string[] {
  const head = header(job);
  const words = (job.descriptionText ?? '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [head];
  if (opts.mode === 'truncate') return [withHeader(head, words.join(' '))];

  const budget = Math.max(1, opts.chunkTokens - countTokens(head));
  const chunks: string[] = [];
  let start = 0;
  for (;;) {
    let size = Math.min(budget, words.length - start);
    while (
      size > 1 &&
      countTokens(
        withHeader(head, words.slice(start, start + size).join(' ')),
      ) > opts.chunkTokens
    ) {
      size -= 1;
    }
    chunks.push(withHeader(head, words.slice(start, start + size).join(' ')));
    if (start + size >= words.length) return chunks;
    // The overlap is at most half the window, so a long header still lets it advance.
    start += Math.max(
      1,
      size - Math.min(opts.overlapTokens, Math.floor(size / 2)),
    );
  }
}

/** sha256 hex of the parts joined by NUL, so ['a','b'] differs from ['ab']. */
export function textHash(parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}
