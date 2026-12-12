import { ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UserGuard } from 'src/common/guards';
import { pauseTicks } from 'src/infrastructure/jobs/steps/collect/pause-ticks';
import { ResumeSearchesDto } from './dto/resume-searches.dto';
import { FakeActivityRepository } from './testing/fakes';
import { SearchesController } from './searches.controller';

function setup() {
  const activity = new FakeActivityRepository();
  return { activity, controller: new SearchesController(activity) };
}

/** A scope with no new match. */
const quiet = { newMatches: 0, newMatchesSince: null, ticks: 0 };

const idle = { paused: false, lastActiveAt: null, ...quiet };
const idlePosts = { ...idle, gmail: 'none' };

describe('SearchesController', () => {
  it('GET returns the three scopes', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: {
        paused: true,
        lastActiveAt: new Date('2026-11-20T10:00:00.000Z'),
        ...quiet,
      },
      indeed: { paused: false, lastActiveAt: null, ...quiet },
      posts: {
        paused: true,
        lastActiveAt: new Date('2026-11-21T10:00:00.000Z'),
        gmail: 'none',
        ...quiet,
      },
    });
    await expect(controller.state('u1')).resolves.toEqual({
      board: {
        paused: true,
        lastActiveAt: '2026-11-20T10:00:00.000Z',
        ...quiet,
      },
      indeed: idle,
      posts: {
        paused: true,
        lastActiveAt: '2026-11-21T10:00:00.000Z',
        gmail: 'none',
        ...quiet,
      },
    });
    await expect(controller.state('nobody')).resolves.toEqual({
      board: idle,
      indeed: idle,
      posts: idlePosts,
    });
  });

  it('returns newMatches, newMatchesSince and ticks per scope', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: {
        paused: true,
        lastActiveAt: null,
        newMatches: 7,
        newMatchesSince: new Date('2026-12-09T08:00:00.000Z'),
        ticks: 6,
      },
      indeed: { paused: false, lastActiveAt: null, ...quiet },
      posts: { paused: false, lastActiveAt: null, gmail: 'none', ...quiet },
    });
    const result = await controller.state('u1');
    expect(result.board).toMatchObject({
      newMatches: 7,
      newMatchesSince: '2026-12-09T08:00:00.000Z',
      ticks: 6,
    });
    expect(result.indeed).toMatchObject(quiet);
  });

  it('GET returns posts.gmail', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: { paused: false, lastActiveAt: null, ...quiet },
      indeed: { paused: false, lastActiveAt: null, ...quiet },
      posts: { paused: true, lastActiveAt: null, gmail: 'expired', ...quiet },
    });
    const result = await controller.state('u1');
    expect(result.posts.gmail).toBe('expired');
    expect(result.board).not.toHaveProperty('gmail');
  });

  it('POST resume passes the scope', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: { paused: true, lastActiveAt: null, ...quiet },
      indeed: { paused: true, lastActiveAt: null, ...quiet },
      posts: { paused: true, lastActiveAt: null, gmail: 'none', ...quiet },
    });
    const result = await controller.resume('u1', { scope: 'indeed' });
    expect(activity.resumed.map((r) => [r.userId, r.scope])).toEqual([
      ['u1', 'indeed'],
    ]);
    expect(result.indeed.paused).toBe(false);
    expect(result.indeed.lastActiveAt).toEqual(expect.any(String));
    expect(result.board).toEqual({
      paused: true,
      lastActiveAt: null,
      ...quiet,
    });
    expect(result.posts.paused).toBe(true);
  });

  it('resume is idempotent', async () => {
    const { controller } = setup();
    const first = await controller.resume('u1', { scope: 'board' });
    const second = await controller.resume('u1', { scope: 'board' });
    expect(first.board.paused).toBe(false);
    expect(second.board.paused).toBe(false);
  });

  it.each([
    {},
    { scope: 'greenhouse' },
    { scope: null },
    { scope: 'board', extra: 1 },
  ])('POST resume rejects %j with 400', async (body) => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    await expect(
      pipe.transform(body, { type: 'body', metatype: ResumeSearchesDto }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it.each(['board', 'indeed', 'posts'])(
    'POST resume accepts %s',
    async (scope) => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      await expect(
        pipe.transform(
          { scope },
          { type: 'body', metatype: ResumeSearchesDto },
        ),
      ).resolves.toEqual({ scope });
    },
  );

  it('passes pauseTicks() to userStates on GET and resume', async () => {
    const { activity, controller } = setup();
    const read = vi.spyOn(activity, 'userStates');
    await controller.state('u1');
    await controller.resume('u1', { scope: 'board' });
    // The fake's resume reads the states too, with the user id alone.
    expect(
      read.mock.calls.filter((call: unknown[]) => call.length === 3),
    ).toEqual([
      ['u1', expect.any(Date), pauseTicks()],
      ['u1', expect.any(Date), pauseTicks()],
    ]);
  });

  it('requires the user token', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SearchesController)).toContain(
      UserGuard,
    );
  });
});
