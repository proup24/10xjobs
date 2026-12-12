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
  importance = 5,
) => ({ technology: { code, text: code ?? 'x' }, kind, importance });
const skills = (...codes: string[]) =>
  codes.map((technology) => ({ technology }));

describe('pickTech', () => {
  it('keeps main and must only, never nice', () => {
    expect(
      pickTech(
        [req('ts', 'nice', 9), req('pg', 'must', 1), req(null, 'main', 9)],
        skills('ts', 'pg'),
        labels,
      ),
    ).toEqual(['Postgres']);
  });

  it('puts main before must, whatever the importance, then label order, top 2', () => {
    const reqs = [
      req('k8s', 'must', 9),
      req('pg', 'main', 1),
      req('ts', 'must', 9),
      req('go', 'must', 9),
    ];
    expect(pickTech(reqs, skills('ts', 'pg', 'go', 'k8s'), labels)).toEqual([
      'Postgres',
      'Go',
    ]);
  });

  it('counts a technology asked as main and must as main', () => {
    const reqs = [req('ts', 'must'), req('go', 'must'), req('ts', 'main')];
    expect(pickTech(reqs, skills('ts', 'go', 'ts'), labels)).toEqual([
      'TypeScript',
      'Go',
    ]);
  });

  it('none shared gives []', () => {
    expect(pickTech([req('ts', 'main')], skills('go'), labels)).toEqual([]);
  });
});
