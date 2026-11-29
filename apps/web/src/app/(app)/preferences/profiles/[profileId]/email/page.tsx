import { ProfileTemplate } from '@/components/preferences/template-editor';
import {
  loadPreviewValues,
  loadTemplate,
} from '@/lib/preferences/email-template';
import { SECTION_TITLES, preferencesTitle } from '@/lib/preferences/titles';
import { requireOwnProfile } from '../../../guard';

export const dynamic = 'force-dynamic';

export const metadata = { title: preferencesTitle(SECTION_TITLES.email) };

export default async function Page({
  params,
}: {
  params: Promise<{ profileId: string }>;
}) {
  const { supabase, profileId } = await requireOwnProfile(
    (await params).profileId,
  );
  const [{ template, source }, preview] = await Promise.all([
    loadTemplate(supabase, profileId),
    loadPreviewValues(supabase),
  ]);
  return (
    // Keyed on the source: switching remounts the editor on the new template.
    <ProfileTemplate
      key={source}
      profileId={profileId}
      source={source}
      template={template}
      preview={preview}
    />
  );
}
