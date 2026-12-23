import { fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import { CompanySummary } from '@/core/setup/components/home/CompanySummary';

/** /setup/resumen — the summary of the company on its own page (a phone's `/setup` is the list). */
export default async function SetupSummaryPage() {
  await requireSetupManage();
  const me = await fetchMe();
  const modules = me.kind === 'ok' ? me.modules : [];
  const permissions = me.kind === 'ok' ? me.user.permissions : [];

  return (
    <CompanySummary
      sections={setupSectionsFor(modules, permissions)}
      modules={modules}
      permissions={permissions}
    />
  );
}
