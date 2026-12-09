/** Dot product. Inputs are L2-normalized, so this is cosine similarity. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** Mean of the vectors, L2-normalized. Throws on an empty list. */
export function meanNormalized(vectors: number[][]): number[] {
  if (vectors.length === 0) throw new Error('meanNormalized: no vectors');
  const dim = vectors[0].length;
  const mean = new Array<number>(dim).fill(0);
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) mean[i] += v[i];
  }
  let norm = 0;
  for (let i = 0; i < dim; i++) {
    mean[i] /= vectors.length;
    norm += mean[i] * mean[i];
  }
  norm = Math.sqrt(norm);
  return mean.map((x) => x / norm);
}
