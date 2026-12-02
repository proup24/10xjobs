import { ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { UserGuard } from 'src/common/guards';
import { ResumeSearchesDto } from './dto/resume-searches.dto';
import { FakeActivityRepository } from './testing/fakes';
import { SearchesController } from './searches.controller';

function setup(hours = 24) {
  const activity = new FakeActivityRepository();
  const config = {
    get: (key: string) =>
      key === 'SEARCH_PAUSE_AFTER_HOURS' ? hours : undefined,
  } as unknown as ConfigService<{ SEARCH_PAUSE_AFTER_HOURS: number }, true>;
  return { activity, controller: new SearchesController(activity, config) };
}

const idle = { paused: false, lastActiveAt: null };
const idlePosts = { ...idle, gmail: 'none' };

describe('SearchesController', () => {
  it('GET returns the three scopes', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: {
        paused: true,
        lastActiveAt: new Date('2026-11-20T10:00:00.000Z'),
      },
      indeed: { paused: false, lastActiveAt: null },
      posts: {
        paused: true,
        lastActiveAt: new Date('2026-11-21T10:00:00.000Z'),
        gmail: 'none',
      },
    });
    await expect(controller.state('u1')).resolves.toEqual({
      board: { paused: true, lastActiveAt: '2026-11-20T10:00:00.000Z' },
      indeed: idle,
      posts: {
        paused: true,
        lastActiveAt: '2026-11-21T10:00:00.000Z',
        gmail: 'none',
      },
    });
    await expect(controller.state('nobody')).resolves.toEqual({
      board: idle,
      indeed: idle,
      posts: idlePosts,
    });
  });

  it('GET returns posts.gmail', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: { paused: false, lastActiveAt: null },
      indeed: { paused: false, lastActiveAt: null },
      posts: { paused: true, lastActiveAt: null, gmail: 'expired' },
    });
    const result = await controller.state('u1');
    expect(result.posts.gmail).toBe('expired');
    expect(result.board).not.toHaveProperty('gmail');
  });

  it('POST resume passes the scope', async () => {
    const { activity, controller } = setup();
    activity.states.set('u1', {
      board: { paused: true, lastActiveAt: null },
      indeed: { paused: true, lastActiveAt: null },
      posts: { paused: true, lastActiveAt: null, gmail: 'none' },
    });
    const result = await controller.resume('u1', { scope: 'indeed' });
    expect(activity.resumed.map((r) => [r.userId, r.scope])).toEqual([
      ['u1', 'indeed'],
    ]);
    expect(result.indeed.paused).toBe(false);
    expect(result.indeed.lastActiveAt).toEqual(expect.any(String));
    expect(result.board).toEqual({ paused: true, lastActiveAt: null });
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

  it('requires the user token', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SearchesController)).toContain(
      UserGuard,
    );
  });
});
