import { setupStepTitle, stepPath } from '@/lib/setup/steps';
import { TermsStep } from '@/components/setup/terms-step';
import { loadEligibility, loadSetupProfile } from '@/lib/setup/load';
import { loadValueLists } from '@/lib/setup/value-lists';
import { requireSetupStep } from '../guard';
import { saveTermsAction } from '../actions';

export const dynamic = 'force-dynamic';

export const metadata = { title: setupStepTitle('terms') };

export default async function Page() {
  const { supabase, snapshot } = await requireSetupStep('terms');
  const [stored, lists, eligibility] = await Promise.all([
    snapshot.profile
      ? loadSetupProfile(supabase, snapshot.profile.id)
      : Promise.resolve(null),
    loadValueLists(supabase),
    loadEligibility(supabase),
  ]);
  const initial = snapshot.profile
    ? (stored?.terms ?? null)
    : (snapshot.draft?.terms ?? null);
  return (
    <TermsStep
      initial={initial}
      lists={{
        regions: lists.regions,
        countries: lists.countries,
        cities: lists.cities,
        contractTypes: lists.contractTypes,
        engagements: lists.engagements,
        currencies: lists.currencies,
      }}
      eligibility={eligibility}
      eligibilityHref={stepPath('eligibility')}
      hasProfile={snapshot.profile !== null}
      onSave={saveTermsAction}
    />
  );
}
