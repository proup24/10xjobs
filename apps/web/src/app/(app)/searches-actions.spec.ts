// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resumeSearchesAction } from './searches-actions';

const engine = vi.hoisted(() => ({ resumeSearches: vi.fn() }));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));

beforeEach(() => vi.clearAllMocks());

describe('resumeSearchesAction', () => {
  it.each([
    ['board', '/'],
    ['indeed', '/indeed'],
    ['posts', '/posts'],
  ] as const)(
    'resumes the given scope and revalidates its tab (%s)',
    async (scope, path) => {
      engine.resumeSearches.mockResolvedValue({ kind: 'ok', data: {} });
      expect(await resumeSearchesAction(scope)).toEqual({ ok: true });
      expect(engine.resumeSearches).toHaveBeenCalledWith(scope);
      expect(revalidatePath).toHaveBeenCalledWith(path);
    },
  );

  it('is not ok when the engine refuses, and revalidates nothing', async () => {
    engine.resumeSearches.mockResolvedValue({ kind: 'unauthorized' });
    expect(await resumeSearchesAction('board')).toEqual({ ok: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('is not ok when the engine is down', async () => {
    engine.resumeSearches.mockRejectedValue(new Error('down'));
    expect(await resumeSearchesAction('board')).toEqual({ ok: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
