import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import { SetupHome } from '@/core/setup/components/SetupHome';

/**
 * /setup — the summary of the company on a wide screen, the list of areas on a phone.
 *
 * Auth: same gate as the existing /admin/users route — JWT in the
 * `vantegrate_session` cookie, plus a server-side `profile === 'admin'`
 * check. Non-admins are redirected to the landing route.
 */
export default async function SetupPage() {
  await requireSetupManage();
  const me = await fetchMe();
  const modules = me.kind === 'ok' ? me.modules : [];
  const permissions = me.kind === 'ok' ? me.user.permissions : [];

  return (
    <SetupHome
      sections={setupSectionsFor(modules, permissions)}
      modules={modules}
      permissions={permissions}
    />
  );
}
