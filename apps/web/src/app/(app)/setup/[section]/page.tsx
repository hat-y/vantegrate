import { notFound, redirect } from 'next/navigation';
import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import { legacySetupRedirect } from '@/core/setup/redirects';

/**
 * /setup/[section] — old section landing, kept so existing links work: it redirects to /setup.
 * Unknown or unlicensed sections are still a 404.
 */
export default async function SetupSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  await requireSetupManage();


  const { section } = await params;
  const me = await fetchMe();
  const sections = setupSectionsFor(
    me.kind === 'ok' ? me.modules : [],
    me.kind === 'ok' ? me.user.permissions : [],
  );
  const knownSection = sections.find(
    (s) => s.ID === section.toLowerCase(),
  );

  if (!knownSection) {
    notFound();
  }

  // The sidebar is grouped by task now: the old section landings go to the home.
  redirect(legacySetupRedirect(knownSection.ID) ?? '/setup');
}
