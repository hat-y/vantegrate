import { notFound, redirect } from 'next/navigation';
import { Suspense } from 'react';
import { canChooseVantiosModels, fetchMe, requireSetupManage } from '@/core/auth/me';
import { setupSectionsFor } from '@/core/setup/sections';
import ArconteSetupPage from '@/core/modules/arconte/components/ArconteSetupPage';
import { isArconteSetupView } from '@/core/modules/arconte/lib/setupViews';
import { legacySetupRedirect } from '@/core/setup/redirects';
import { sectionLeafItems } from '@/core/setup/types';
import AssistantRuntimeSettings from '@/core/modules/assistant/components/AssistantRuntimeSettings';
import {
  AssistantRuntimeConfigError,
  resolveAssistantRuntimeTarget,
} from '@/core/modules/assistant/lib/assistantRuntimeTarget';
import { listAssistantRuntimeConfigs } from '@/core/modules/assistant/lib/assistantRuntimeClient';
import { UsersPage } from '@/core/setup/components/UsersPage';
import { PermissionSetsPage } from '@/core/setup/components/PermissionSetsPage';
import {
  parseDetailPane,
  parseGroupDetailPane,
} from '@/core/setup/permissions/detailPane';
import { PermissionSetGroupsPage } from '@/core/setup/components/PermissionSetGroupsPage';
import { ChatFoldersPage } from '@/core/setup/components/ChatFoldersPage';
import { CompanySettingsPage } from '@/core/setup/components/CompanySettingsPage';
import { CurrencySettingsPage } from '@/core/setup/components/CurrencySettingsPage';
import { VantiosSettingsPage } from '@/core/modules/vantios/setup/VantiosSettingsPage';
import { VantiosAppModelsPage } from '@/core/modules/vantios/setup/VantiosAppModelsPage';
import { VantiosUsagePage } from '@/core/modules/vantios/setup/VantiosUsagePage';
import { VantiosConversationsPage } from '@/core/modules/vantios/setup/VantiosConversationsPage';
import { VantiosInstructionsPage } from '@/core/modules/vantios/setup/VantiosInstructionsPage';
import { ExternalCredentialsPage } from '@/core/setup/components/ExternalCredentialsPage';
import { EmailMailboxesPage } from '@/core/setup/components/EmailMailboxesPage';
import { NavigationAdminPage } from '@/core/setup/components/NavigationAdminPage';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { chatClient } from '@/core/modules/chat/lib/chatClient';
import type {
  PermissionSetDto,
  PermissionSetGroupDto,
} from '@/core/setup/permissions/types';

function PermissionSetsPageBoundary(
  props: React.ComponentProps<typeof PermissionSetsPage>,
) {
  return (
    <Suspense
      fallback={
        <p className="p-6 text-sm text-text-muted">Cargando conjuntos de permisos…</p>
      }
    >
      <PermissionSetsPage {...props} />
    </Suspense>
  );
}

function PermissionSetGroupsPageBoundary(
  props: React.ComponentProps<typeof PermissionSetGroupsPage>,
) {
  return (
    <Suspense
      fallback={
        <p className="p-6 text-sm text-text-muted">
          Cargando grupos de conjuntos de permisos…
        </p>
      }
    >
      <PermissionSetGroupsPage {...props} />
    </Suspense>
  );
}

/**
 * /setup/[section]/[item] — item detail.
 *
 * Each known (section, item) pair dispatches to its dedicated form.
 * Unknown combinations hit `notFound()`.
 *
 * Next.js 16: dynamic `params` / `searchParams` are Promises.
 */
export default async function SetupItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string; item: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSetupManage();

  const { section, item } = await params;
  const moved = legacySetupRedirect(section, item);
  if (moved) redirect(moved);
  const query = await searchParams;
  const me = await fetchMe();
  // Items that need a grant (Conversaciones) are not in the list without it: 404.
  const knownSection = setupSectionsFor(
    me.kind === 'ok' ? me.modules : [],
    me.kind === 'ok' ? me.user.permissions : [],
  ).find((s) => s.ID === section.toLowerCase());
  if (!knownSection) {
    notFound();
  }

  const knownItem = sectionLeafItems(knownSection).find(
    (i) => i.ID === item.toLowerCase(),
  );
  if (!knownItem) {
    notFound();
  }

  // «Modelo de IA» of an app (S13): Arconte and Sellium. The item exists only with the VantiOS
  // licence and the models grant (`setupSectionsFor` above), so anything else was a 404 already.
  if (
    (knownSection.ID === 'arconte' || knownSection.ID === 'sellium') &&
    knownItem.ID === 'modelo-ia'
  ) {
    return (
      <VantiosAppModelsPage app={knownSection.ID} section={knownSection} item={knownItem} />
    );
  }

  if (knownSection.ID === 'arconte' && isArconteSetupView(knownItem.ID)) {
    return (
      <ArconteSetupPage
        key={knownItem.ID}
        view={knownItem.ID}
        section={knownSection}
        item={knownItem}
        canManage
      />
    );
  }

  if (knownSection.ID === 'agentes' && knownItem.ID === 'general') {
    return await renderAssistantRuntimePage();
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'users') {
    return <UsersPage />;
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'permission-sets'
  ) {
    return await renderPermissionSetsPage(query);
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'empresa') {
    return <CompanySettingsPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'moneda') {
    return <CurrencySettingsPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'vantios') {
    return <VantiosSettingsPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'vantios-conversaciones') {
    return <VantiosConversationsPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'vantios-consumo') {
    return (
      <VantiosUsagePage canChooseModels={canChooseVantiosModels(me)} />
    );
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'vantios-instrucciones'
  ) {
    return <VantiosInstructionsPage />;
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'credenciales-externas'
  ) {
    return <ExternalCredentialsPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'correo') {
    return <EmailMailboxesPage />;
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'navegacion') {
    return <NavigationAdminPage />;
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'permission-set-groups'
  ) {
    return await renderPermissionSetGroupsPage(query);
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'carpetas') {
    return await renderChatFoldersPage();
  }

  notFound();
}

function firstQuery(
  value: string | string[] | undefined,
): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}

async function renderPermissionSetsPage(
  query: Record<string, string | string[] | undefined>,
): Promise<React.ReactElement> {
  const startCreate = firstQuery(query.new) === '1';
  const initialKey = firstQuery(query.key);
  const initialPane = parseDetailPane({
    pane: firstQuery(query.pane),
    resource: firstQuery(query.resource),
    tabId: firstQuery(query.tabId),
  });

  try {
    const sets = await backServerFetch<PermissionSetDto[]>('/permission-sets');
    return (
      <PermissionSetsPageBoundary
        initialSets={sets}
        startCreate={startCreate}
        initialKey={initialKey}
        initialPane={initialPane}
      />
    );
  } catch (err: unknown) {
    return (
      <PermissionSetsPageBoundary
        initialSets={[]}
        startCreate={startCreate}
        initialKey={initialKey}
        initialPane={initialPane}
        initialError={{
          message:
            err instanceof Error
              ? err.message
              : 'No se pudieron cargar los conjuntos de permisos.',
          code: 'UPSTREAM_ERROR',
        }}
      />
    );
  }
}

function normalizeGroupPayload(raw: unknown): PermissionSetGroupDto[] {
  if (Array.isArray(raw)) return raw as PermissionSetGroupDto[];
  if (raw && typeof raw === 'object' && 'groups' in raw) {
    const groups = (raw as { groups?: unknown }).groups;
    return Array.isArray(groups) ? (groups as PermissionSetGroupDto[]) : [];
  }
  return [];
}

async function renderPermissionSetGroupsPage(
  query: Record<string, string | string[] | undefined>,
): Promise<React.ReactElement> {
  const startCreate = firstQuery(query.new) === '1';
  const initialKey = firstQuery(query.key);
  const initialPane = parseGroupDetailPane({
    pane: firstQuery(query.pane),
  });

  try {
    const raw = await backServerFetch<unknown>('/permission-set-groups');
    const groups = normalizeGroupPayload(raw).map((g) => ({
      ...g,
      componentSets: Array.isArray(g.componentSets) ? g.componentSets : [],
    }));
    return (
      <PermissionSetGroupsPageBoundary
        initialGroups={groups}
        startCreate={startCreate}
        initialKey={initialKey}
        initialPane={initialPane}
      />
    );
  } catch (err: unknown) {
    return (
      <PermissionSetGroupsPageBoundary
        initialGroups={[]}
        startCreate={startCreate}
        initialKey={initialKey}
        initialPane={initialPane}
        initialError={{
          message:
            err instanceof Error
              ? err.message
              : 'No se pudieron cargar los grupos de conjuntos de permisos.',
          code: 'UPSTREAM_ERROR',
        }}
      />
    );
  }
}

async function renderAssistantRuntimePage(): Promise<React.ReactElement> {
  try {
    resolveAssistantRuntimeTarget();
    const envelope = await listAssistantRuntimeConfigs();
    return <AssistantRuntimeSettings initialItems={envelope.items} />;
  } catch (err: unknown) {
    if (err instanceof AssistantRuntimeConfigError) {
      // The cause (missing deployment settings) is for whoever deploys: server log only.
      console.warn(`[setup] ${err.message}`);
      return <AssistantRuntimeSettings notConfigured />;
    }
    return (
      <AssistantRuntimeSettings
        initialError={{
          message:
            err instanceof Error
              ? err.message
              : 'No se pudo obtener la lista de versiones.',
          code:
            err &&
            typeof err === 'object' &&
            'code' in err &&
            typeof (err as { code?: unknown }).code === 'string'
              ? (err as { code: string }).code
              : 'INTERNAL_ERROR',
        }}
      />
    );
  }
}

async function renderChatFoldersPage() {
  let folders: Awaited<ReturnType<typeof chatClient.listFoldersAdmin>> = {
    folders: [],
    unfiledCount: 0,
  };
  let rules: Awaited<ReturnType<typeof chatClient.listFolderRules>> = [];
  let error: string | null = null;
  try {
    const [foldersResult, rulesResult] = await Promise.all([
      chatClient.listFoldersAdmin(),
      chatClient.listFolderRules(),
    ]);
    folders = foldersResult;
    rules = rulesResult;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  return (
    <ChatFoldersPage
      initialFolders={folders.folders}
      initialRules={rules}
      unfiledCount={folders.unfiledCount ?? 0}
      initialError={error}
    />
  );
}
