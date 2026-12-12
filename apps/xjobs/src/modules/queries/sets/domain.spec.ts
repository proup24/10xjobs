import { SkillDomain } from 'src/common/enums';
import { domainFor } from './domain';

describe('domainFor', () => {
  // The same answers as the web's `domainFor` (apps/web/src/lib/setup/mapping.ts).
  it.each([
    ['backend_engineer', SkillDomain.backend],
    ['frontend_engineer', SkillDomain.frontend],
    ['fullstack_engineer', SkillDomain.fullstack],
    ['mobile_engineer', SkillDomain.mobile],
    ['site_reliability_engineer', SkillDomain.devops],
    ['data_engineer', SkillDomain.data],
    ['ai_engineer', SkillDomain.ml],
    ['security_engineer', SkillDomain.security],
    ['qa_engineer', SkillDomain.qa],
  ])('maps %s to %s', (position, domain) => {
    expect(domainFor(position)).toBe(domain);
  });

  it('falls back to backend for any other position', () => {
    expect(domainFor('tech_lead')).toBe(SkillDomain.backend);
    expect(domainFor('engineering_manager')).toBe(SkillDomain.backend);
  });

  it('never reads an inherited key as a position', () => {
    expect(domainFor('toString')).toBe(SkillDomain.backend);
    expect(domainFor('__proto__')).toBe(SkillDomain.backend);
  });
});
