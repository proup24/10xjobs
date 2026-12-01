import { TemplateEditor } from '@/components/preferences/template-editor';
import {
  loadPreviewValues,
  loadTemplates,
} from '@/lib/preferences/email-template';
import { SECTION_TITLES, preferencesTitle } from '@/lib/preferences/titles';
import { requireSignedIn } from '../guard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: preferencesTitle(SECTION_TITLES.emailTemplate),
};

export default async function Page() {
  const { supabase } = await requireSignedIn();
  const [{ templates }, preview] = await Promise.all([
    loadTemplates(supabase, null),
    loadPreviewValues(supabase),
  ]);
  return (
    <TemplateEditor profileId={null} templates={templates} preview={preview} />
  );
}
