import { requireSetupManage } from '@/core/auth/me';
import { SETUP_REGISTRY } from '@/core/setup/registry';
import { SetupHome } from '@/core/setup/components/SetupHome';

/**
 * /setup — Salesforce-style configuration home.
 *
 * Auth: same gate as the existing /admin/users route — JWT in the
 * `vantegrate_session` cookie, plus a server-side `profile === 'admin'`
 * check. Non-admins are redirected to the landing route.
 */
export default async function SetupPage() {
  await requireSetupManage();

  return <SetupHome sections={SETUP_REGISTRY} />;
}
