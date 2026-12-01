import { Channel } from 'src/common/enums';
import { scopeOfChannel } from './activity.sql';

describe('scopeOfChannel', () => {
  it.each([
    [Channel.LINKEDIN_JOB_BOARD, 'board'],
    [Channel.LINKEDIN_JOB_BOARD_CHEAP, 'board'],
    [Channel.LINKEDIN_JOB_BOARD_BEBITY, 'board'],
    [Channel.INDEED, 'indeed'],
    [Channel.LINKEDIN_POSTS, 'posts'],
    [Channel.GREEN_HOUSE, null],
    [Channel.ASHBY, null],
  ] as const)('%s is in %s', (channel, scope) => {
    expect(scopeOfChannel(channel)).toBe(scope);
  });
});
