import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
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
  const me = await fetchMe();

  return (
    <SetupHome
      sections={setupSectionsFor(
        me.kind === 'ok' ? me.modules : [],
        me.kind === 'ok' ? me.user.permissions : [],
      )}
    />
  );
}
