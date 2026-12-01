import type { GmailStatusView } from '@xjobs/engine-client';
import { BlockedAddressesSection } from '@/components/preferences/blocked-addresses-section';
import { GmailCard, GmailNotice } from '@/components/preferences/gmail-card';
import { ProfileOrder } from '@/components/preferences/profile-order';
import {
  DailyCapForm,
  OtherLanguagesChoice,
  PauseSwitch,
} from '@/components/preferences/sending-settings-form';
import { engineClient } from '@/lib/engine/server';
import {
  loadBlockedAddresses,
  loadSendingSettings,
  orderProfiles,
} from '@/lib/preferences/sending';
import { SECTION_TITLES, preferencesTitle } from '@/lib/preferences/titles';
import { preferenceProfiles } from '../data';
import { requireSignedIn } from '../guard';

export const dynamic = 'force-dynamic';

export const metadata = { title: preferencesTitle(SECTION_TITLES.sending) };

/** The Gmail connection from the engine, or null when it can't be read. */
async function loadGmail(): Promise<GmailStatusView | null> {
  try {
    const r = await (await engineClient()).gmailStatus();
    return r.kind === 'ok' ? r.data : null;
  } catch {
    return null;
  }
}

function Heading({
  id,
  title,
  lead,
}: {
  id: string;
  title: string;
  lead?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 id={id} className="text-title-5">
        {title}
      </h3>
      {lead && <p className="text-muted-foreground">{lead}</p>}
    </div>
  );
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { supabase } = await requireSignedIn();
  const [gmail, settings, addresses, { items, labels }, params] =
    await Promise.all([
      loadGmail(),
      loadSendingSettings(supabase),
      loadBlockedAddresses(supabase),
      // The layout already read the profiles; `cache` hands back the same list.
      preferenceProfiles(),
      searchParams,
    ]);
  const notice = typeof params.gmail === 'string' ? params.gmail : undefined;
  // Oldest first, as the list comes; the stored order goes before the rest.
  const published = items.filter((p) => p.state === 'published');
  const profiles = orderProfiles(
    published.map((p) => p.id),
    settings.profileOrder,
  ).map((id) => ({ id, label: labels[id] ?? 'Profile' }));

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-2">
        <h2 className="text-title-4">{SECTION_TITLES.sending}</h2>
        <p className="text-muted-foreground">
          How 10xjobs emails hiring-post authors from your Gmail.
        </p>
      </div>

      <section aria-labelledby="gmail-title" className="flex flex-col gap-4">
        <Heading id="gmail-title" title="Gmail" />
        <GmailNotice value={notice} />
        <GmailCard gmail={gmail} />
      </section>

      <section aria-labelledby="limit-title" className="flex flex-col gap-4">
        <Heading id="limit-title" title="Daily limit" />
        {/* Keyed on the server values: a refresh re-syncs what the control shows. */}
        <DailyCapForm key={settings.dailyCap} dailyCap={settings.dailyCap} />
      </section>

      <section aria-labelledby="pause-title" className="flex flex-col gap-4">
        <Heading id="pause-title" title="Pause sending" />
        <PauseSwitch
          key={`${settings.paused}:${settings.pausedReason}`}
          paused={settings.paused}
          pausedReason={settings.pausedReason}
        />
      </section>

      <section
        aria-labelledby="languages-title"
        className="flex flex-col gap-4"
      >
        <Heading
          id="languages-title"
          title="Posts in other languages"
          lead="What an email gets when the post is not in English."
        />
        <OtherLanguagesChoice
          labelledBy="languages-title"
          key={settings.otherLanguages}
          otherLanguages={settings.otherLanguages}
        />
      </section>

      <section aria-labelledby="order-title" className="flex flex-col gap-4">
        <Heading
          id="order-title"
          title="Profile order"
          lead="The first profile that matches a post sends its resume and template."
        />
        <ProfileOrder
          key={profiles.map((p) => p.id).join(',')}
          profiles={profiles}
        />
      </section>

      <section
        aria-labelledby="blocked-addresses-title"
        className="flex flex-col gap-4"
      >
        <Heading
          id="blocked-addresses-title"
          title="Never email these addresses"
          lead="Posts that ask you to write to one of these are never emailed."
        />
        <BlockedAddressesSection addresses={addresses} />
      </section>
    </div>
  );
}
