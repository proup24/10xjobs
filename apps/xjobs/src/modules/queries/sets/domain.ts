import { SkillDomain } from 'src/common/enums';

/** The same table as the web's `domainFor` (apps/web/src/lib/setup/mapping.ts); keep the two in step. */
const DOMAIN_BY_POSITION: Readonly<Record<string, SkillDomain>> = {
  backend_engineer: SkillDomain.backend,
  frontend_engineer: SkillDomain.frontend,
  fullstack_engineer: SkillDomain.fullstack,
  mobile_engineer: SkillDomain.mobile,
  devops_engineer: SkillDomain.devops,
  site_reliability_engineer: SkillDomain.devops,
  platform_engineer: SkillDomain.devops,
  cloud_engineer: SkillDomain.devops,
  data_engineer: SkillDomain.data,
  ml_engineer: SkillDomain.ml,
  ai_engineer: SkillDomain.ml,
  security_engineer: SkillDomain.security,
  qa_engineer: SkillDomain.qa,
};

/**
 * The search domain of a profile, from its position (a role_kinds code);
 * anything unlisted is backend. Every search of the profile takes it, and it is
 * part of each builder's hash.
 */
export function domainFor(position: string): SkillDomain {
  return Object.hasOwn(DOMAIN_BY_POSITION, position)
    ? DOMAIN_BY_POSITION[position]
    : SkillDomain.backend;
}
