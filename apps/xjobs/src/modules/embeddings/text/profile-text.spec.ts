import { profileText } from './profile-text';

describe('profileText', () => {
  it('orders skills by importance then mastery', () => {
    expect(
      profileText({
        profileId: 'p1',
        matchVersion: 1,
        position: 'Fullstack Engineer',
        seniorities: ['senior'],
        skills: [
          { technology: 'React', importance: 3, mastery: 5 },
          { technology: 'TypeScript', importance: 9, mastery: 4 },
        ],
      }),
    ).toBe('senior Fullstack Engineer. Skills: TypeScript, React');
  });
});
