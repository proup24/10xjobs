import { TemplateEditor } from '@/components/preferences/template-editor';
import {
  loadPreviewValues,
  loadTemplate,
} from '@/lib/preferences/email-template';
import { SECTION_TITLES, preferencesTitle } from '@/lib/preferences/titles';
import { requireSignedIn } from '../guard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: preferencesTitle(SECTION_TITLES.emailTemplate),
};

export default async function Page() {
  const { supabase } = await requireSignedIn();
  const [{ template }, preview] = await Promise.all([
    loadTemplate(supabase, null),
    loadPreviewValues(supabase),
  ]);
  return (
    <TemplateEditor profileId={null} template={template} preview={preview} />
  );
}
