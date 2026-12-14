import { notFound } from 'next/navigation';
import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import { SetupHome } from '@/core/setup/components/SetupHome';

/**
 * /setup/[section] — section landing.
 *
 * Renders the same `SetupHome` layout as `/setup`, but with the
 * target section preselected via `initialSectionId`. This gives a
 * stable deep-link to each section (and a logical home for the
 * breadcrumb on item pages) without introducing a separate page
 * component.
 *
 * Next.js 16: dynamic `params` is a Promise, must be awaited before
 * destructuring (see node_modules/next/dist/docs/.../page.md).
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

  return <SetupHome sections={sections} />;
}
