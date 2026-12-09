import { redirect, notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import { Suspense } from 'react';
import { hasAdminClaims, verifyToken } from '@/core/auth/jwt';
import { SETUP_REGISTRY } from '@/core/setup/registry';
import { StubItemForm } from '@/core/setup/components/StubItemForm';
import { sectionLeafItems } from '@/core/setup/types';
import AssistantRuntimeSettings from '@/custom/components/assistant/AssistantRuntimeSettings';
import {
  AssistantRuntimeConfigError,
  resolveAssistantRuntimeTarget,
} from '@/custom/lib/assistantRuntimeTarget';
import { listAssistantRuntimeConfigs } from '@/custom/lib/assistantRuntimeClient';
import { PermissionSetsPage } from '@/core/setup/components/PermissionSetsPage';
import {
  parseDetailPane,
  parseGroupDetailPane,
} from '@/core/setup/permissions/detailPane';
import { PermissionSetGroupsPage } from '@/core/setup/components/PermissionSetGroupsPage';
import { ProfilesPage } from '@/core/setup/components/ProfilesPage';
import { ChatFoldersPage } from '@/core/setup/components/ChatFoldersPage';
import { CurrencySettingsPage } from '@/core/setup/components/CurrencySettingsPage';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { chatClient } from '@/custom/lib/chatClient';
import type {
  PermissionSetDto,
  PermissionSetGroupDto,
  RoleKey,
  RolePermissionsDto,
} from '@/core/setup/permissions/types';
import { ROLE_KEYS } from '@/core/setup/permissions/objectCatalog';

function PermissionSetsPageBoundary(
  props: React.ComponentProps<typeof PermissionSetsPage>,
) {
  return (
    <Suspense
      fallback={
        <p className="p-6 text-sm text-text-muted">Cargando Permission Sets…</p>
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
          Cargando Permission Set Groups…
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
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    redirect('/login');
  }

  const decoded = verifyToken(sessionToken);
  if (!decoded || !hasAdminClaims(decoded)) {
    redirect(decoded ? '/dashboard' : '/login');
  }

  const { section, item } = await params;
  const query = await searchParams;
  const knownSection = SETUP_REGISTRY.find(
    (s) => s.ID === section.toLowerCase(),
  );
  if (!knownSection) {
    notFound();
  }

  const knownItem = sectionLeafItems(knownSection).find(
    (i) => i.ID === item.toLowerCase(),
  );
  if (!knownItem) {
    notFound();
  }

  if (knownSection.ID === 'agentes' && knownItem.ID === 'general') {
    return await renderAssistantRuntimePage();
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'permission-sets'
  ) {
    return await renderPermissionSetsPage(query);
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'moneda') {
    return <CurrencySettingsPage />;
  }

  if (
    knownSection.ID === 'administracion' &&
    knownItem.ID === 'permission-set-groups'
  ) {
    return await renderPermissionSetGroupsPage(query);
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'profiles') {
    return await renderProfilesPage(query);
  }

  if (knownSection.ID === 'administracion' && knownItem.ID === 'carpetas') {
    return await renderChatFoldersPage();
  }

  return <StubItemForm section={knownSection} item={knownItem} />;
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
              : 'No se pudo cargar Permission Sets.',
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
              : 'No se pudo cargar Permission Set Groups.',
          code: 'UPSTREAM_ERROR',
        }}
      />
    );
  }
}

async function renderProfilesPage(
  query: Record<string, string | string[] | undefined>,
): Promise<React.ReactElement> {
  const rawKey = firstQuery(query.key);
  const initialKey =
    rawKey && (ROLE_KEYS as readonly string[]).includes(rawKey)
      ? (rawKey as RoleKey)
      : null;

  try {
    const roleResults = await Promise.all(
      ROLE_KEYS.map(async (key) => {
        const body = await backServerFetch<{ role: RolePermissionsDto }>(
          `/roles/${key}/permissions`,
        );
        return body.role;
      }),
    );

    return (
      <ProfilesPage initialRoles={roleResults} initialKey={initialKey} />
    );
  } catch (err: unknown) {
    return (
      <ProfilesPage
        initialRoles={[]}
        initialKey={initialKey}
        initialError={{
          message:
            err instanceof Error
              ? err.message
              : 'No se pudieron cargar los perfiles.',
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
      return (
        <section className="space-y-4 p-6">
          <header>
            <h1 className="font-display text-2xl font-bold text-text-main">
              Configuración General
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-text-muted">
              Edita el prompt del sistema y los parámetros comerciales del
              agente asignado a este bot.
            </p>
          </header>
          <div
            role="alert"
            className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
          >
            <h2 className="text-base font-semibold">
              No se pudo cargar la configuración
            </h2>
            <p className="mt-1">{err.message}</p>
            <p className="mt-3 text-xs text-status-danger/80">
              Definí las variables{' '}
              <code>ASSISTANT_RUNTIME_TENANT_ID</code> y{' '}
              <code>ASSISTANT_RUNTIME_BOT_ID</code> en el entorno del
              servidor para habilitar esta vista.
            </p>
          </div>
        </section>
      );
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
