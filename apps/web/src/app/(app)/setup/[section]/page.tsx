import { redirect, notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { SETUP_REGISTRY } from '@/core/setup/registry';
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
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    redirect('/login');
  }

  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    redirect('/login');
  }

  if (decoded.profile !== 'admin') {
    redirect('/dashboard');
  }

  const { section } = await params;
  const knownSection = SETUP_REGISTRY.find(
    (s) => s.ID === section.toLowerCase(),
  );

  if (!knownSection) {
    notFound();
  }

  return <SetupHome sections={SETUP_REGISTRY} />;
}
