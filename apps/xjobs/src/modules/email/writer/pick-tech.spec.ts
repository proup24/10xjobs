import { pickTech } from './pick-tech';

const labels = new Map([
  ['ts', 'TypeScript'],
  ['pg', 'Postgres'],
  ['go', 'Go'],
  ['k8s', 'Kubernetes'],
]);
const req = (
  code: string | null,
  kind: 'main' | 'must' | 'nice',
  importance: number,
) => ({ technology: { code, text: code ?? 'x' }, kind, importance });

describe('pickTech', () => {
  it('keeps main and must only', () => {
    const skills = [
      { technology: 'ts', mastery: 3 },
      { technology: 'pg', mastery: 3 },
    ];
    expect(
      pickTech(
        [req('ts', 'nice', 9), req('pg', 'must', 1), req(null, 'main', 9)],
        skills,
        labels,
      ),
    ).toEqual(['Postgres']);
  });

  it('orders by importance then mastery then code, top 2', () => {
    const skills = [
      { technology: 'ts', mastery: 2 },
      { technology: 'pg', mastery: 4 },
      { technology: 'go', mastery: 4 },
      { technology: 'go', mastery: 1 },
      { technology: 'k8s', mastery: 5 },
    ];
    const reqs = [
      req('ts', 'main', 5),
      req('pg', 'must', 3),
      req('go', 'must', 3),
      req('k8s', 'must', 1),
    ];
    expect(pickTech(reqs, skills, labels)).toEqual(['TypeScript', 'Go']);
  });

  it('none shared gives []', () => {
    expect(
      pickTech(
        [req('ts', 'main', 5)],
        [{ technology: 'go', mastery: 3 }],
        labels,
      ),
    ).toEqual([]);
  });
});
