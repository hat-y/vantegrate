import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import { AppsSummary } from '@/core/setup/components/home/AppsSummary';

/** /setup/aplicaciones — the summary of the licensed apps. */
export default async function SetupAppsPage() {
  await requireSetupManage();
  const me = await fetchMe();
  const modules = me.kind === 'ok' ? me.modules : [];
  const permissions = me.kind === 'ok' ? me.user.permissions : [];

  return (
    <AppsSummary
      sections={setupSectionsFor(modules, permissions)}
      modules={modules}
      permissions={permissions}
    />
  );
}
