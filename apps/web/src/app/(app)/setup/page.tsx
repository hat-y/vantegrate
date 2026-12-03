import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { SETUP_REGISTRY } from '@/core/setup/registry';
import { SetupHome } from '@/core/setup/components/SetupHome';

/**
 * /setup — Salesforce-style configuration home.
 *
 * Auth: same gate as the existing /admin/users route — JWT in the
 * `vantegrate_session` cookie, plus a server-side `profile === 'admin'`
 * check. Non-admins are redirected to the dashboard.
 */
export default async function SetupPage() {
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

  return <SetupHome sections={SETUP_REGISTRY} />;
}
