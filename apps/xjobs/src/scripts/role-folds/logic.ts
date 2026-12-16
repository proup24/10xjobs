import {
  foldBlockKey,
  foldComponents,
  type FoldSource,
} from 'src/modules/ingest/normalize/role-fold';

export interface FoldMeta {
  jobId: string;
  location: string | null;
}

export interface FoldReport {
  sources: number;
  /** Distinct jobs the sources belong to today. */
  jobsNow: number;
  /** Components: the jobs left after folding. */
  jobsAfter: number;
  /** Components that join more than one current job. */
  groups: number;
  /** The biggest components, by the jobs they join. */
  largest: { company: string; title: string; size: number }[];
  /**
   * Sources with the same company and title (folded) that still end in more
   * than one component. `diffSample` shows words found in only one of the
   * first two variants ("A:" first variant, "B:" second).
   */
  stillSplit: {
    company: string;
    title: string;
    variants: number;
    diffSample: string;
  }[];
}

const LARGEST = 10;
const DIFF_WORDS = 20;

const fold = (value: string | null): string =>
  (value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

const wordsOf = (text: string | null): Set<string> =>
  new Set((text ?? '').split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean));

function diffSample(a: string | null, b: string | null): string {
  const wa = wordsOf(a);
  const wb = wordsOf(b);
  const out: string[] = [];
  for (const w of wa) if (!wb.has(w)) out.push(`A:${w}`);
  for (const w of wb) if (!wa.has(w)) out.push(`B:${w}`);
  return out.slice(0, DIFF_WORDS).join(' ');
}

/** What the fold rule would merge among `sources`, and what it leaves split. */
export function foldReport(
  sources: FoldSource[],
  meta: Map<string, FoldMeta>,
): FoldReport {
  const byId = new Map(sources.map((s) => [s.rawItemId, s]));
  const jobOf = (id: string): string => meta.get(id)?.jobId ?? id;
  const components = foldComponents(sources);
  const componentOf = new Map<string, number>();
  components.forEach((ids, i) => ids.forEach((id) => componentOf.set(id, i)));

  const jobCounts = components.map((ids) => new Set(ids.map(jobOf)).size);
  const largest = components
    .map((ids, i) => {
      const record = byId.get(ids[0])?.record;
      return {
        company: record?.companyName ?? '',
        title: record?.title ?? '',
        size: jobCounts[i],
      };
    })
    .filter((c) => c.size > 1)
    .sort((a, b) => b.size - a.size)
    .slice(0, LARGEST);

  const byTitle = new Map<string, FoldSource[]>();
  for (const source of sources) {
    if (foldBlockKey(source.record) === null) continue;
    const key = JSON.stringify([
      fold(source.record.companyName),
      fold(source.record.title),
    ]);
    byTitle.set(key, [...(byTitle.get(key) ?? []), source]);
  }
  const stillSplit: FoldReport['stillSplit'] = [];
  for (const members of byTitle.values()) {
    const variants = new Map<number, FoldSource>();
    for (const m of members) {
      const c = componentOf.get(m.rawItemId) ?? -1;
      if (!variants.has(c)) variants.set(c, m);
    }
    if (variants.size < 2) continue;
    const [first, second] = [...variants.values()];
    stillSplit.push({
      company: first.record.companyName ?? '',
      title: first.record.title ?? '',
      variants: variants.size,
      diffSample: diffSample(
        first.record.descriptionText,
        second.record.descriptionText,
      ),
    });
  }
  stillSplit.sort((a, b) => b.variants - a.variants);

  return {
    sources: sources.length,
    jobsNow: new Set(sources.map((s) => jobOf(s.rawItemId))).size,
    jobsAfter: components.length,
    groups: jobCounts.filter((n) => n > 1).length,
    largest,
    stillSplit,
  };
}
