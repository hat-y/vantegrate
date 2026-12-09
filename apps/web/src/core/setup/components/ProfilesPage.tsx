'use client';

import React, { useEffect, useMemo, useState, useTransition } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import {
  fetchTabCatalog,
  getRolePermissions,
  replaceRolePermissions,
} from '../permissions/client';
import { ROLE_KEYS, ROLE_LABELS } from '../permissions/objectCatalog';
import {
  appKeysForApps,
  desiredAppGrantsFromAccess,
  effectiveAppAccess,
} from '../permissions/appAccess';
import { diffRoleGrants } from '../permissions/grantsMatrix';
import type { TabCatalogEntry } from '../permissions/tabCatalog';
import type {
  RoleKey,
  RolePermissionsDto,
  SetupApiError,
} from '../permissions/types';

export interface ProfilesPageProps {
  initialRoles: RolePermissionsDto[];
  initialError?: SetupApiError | null;
  initialKey?: RoleKey | null;
}

const btnSecondary =
  'rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors';

const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';

type AppAccessRow = {
  appName: string;
  appLabel: string;
  tabCount: number;
  access: boolean;
};

function appsFromTabCatalog(
  catalog: ReadonlyArray<TabCatalogEntry>,
): Array<{ appName: string; appLabel: string; tabs: TabCatalogEntry[] }> {
  const map = new Map<
    string,
    { appName: string; appLabel: string; tabs: TabCatalogEntry[] }
  >();
  for (const entry of catalog) {
    const key = entry.appName.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.tabs.push(entry);
    } else {
      map.set(key, {
        appName: entry.appName,
        appLabel: entry.appLabel,
        tabs: [entry],
      });
    }
  }
  return [...map.values()].sort((a, b) =>
    a.appLabel.localeCompare(b.appLabel, 'es'),
  );
}


/**
 * Setup → Usuario → Profiles.
 *
 * One job: which Vantegrate Apps this role can open. Object CRUD and
 * feature actions stay on Permission Sets.
 */
export function ProfilesPage({
  initialRoles,
  initialError = null,
  initialKey = null,
}: ProfilesPageProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [roles, setRoles] = useState(initialRoles);
  const [selected, setSelected] = useState<RoleKey | null>(
    initialKey && ROLE_KEYS.includes(initialKey) ? initialKey : null,
  );
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  // Unsaved toggles by lower-cased app name; empty means "as granted".
  const [accessEdits, setAccessEdits] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (initialError?.message) {
      toast({ title: initialError.message, type: 'error' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show once on mount
  }, []);

  const tabCatalogQuery = useQuery({
    queryKey: ['setup', 'tab-catalog'],
    queryFn: fetchTabCatalog,
    retry: false,
  });
  const tabCatalog = useMemo<TabCatalogEntry[]>(
    () => tabCatalogQuery.data?.tabs ?? [],
    [tabCatalogQuery.data],
  );

  const active = useMemo(
    () => roles.find((r) => r.key === selected) ?? null,
    [roles, selected],
  );

  const grantKeys = useMemo(() => {
    if (!active) return new Set<string>();
    return new Set(active.grants.map((g) => g.permissionKey));
  }, [active]);

  const catalogApps = useMemo(
    () => appsFromTabCatalog(tabCatalog),
    [tabCatalog],
  );

  const baseAppRows = useMemo<AppAccessRow[]>(
    () =>
      catalogApps.map((app) => ({
        appName: app.appName,
        appLabel: app.appLabel,
        tabCount: app.tabs.length,
        access: effectiveAppAccess(grantKeys, app.appName),
      })),
    [catalogApps, grantKeys],
  );
  // Derived in render: granted access plus the in-progress edits.
  const appRows = useMemo<AppAccessRow[]>(
    () =>
      !active
        ? []
        : baseAppRows.map((row) => {
            const edited = accessEdits[row.appName.toLowerCase()];
            return edited === undefined ? row : { ...row, access: edited };
          }),
    [active, baseAppRows, accessEdits],
  );

  const stopEditing = () => {
    setEditing(false);
    setAccessEdits({});
  };

  const selectRole = (key: RoleKey) => {
    stopEditing();
    setSelected(key);
    router.push(`/setup/administracion/profiles?key=${encodeURIComponent(key)}`);
  };

  const refreshRole = async (key: RoleKey) => {
    const next = await getRolePermissions(key);
    setRoles((prev) => {
      const others = prev.filter((r) => r.key !== key);
      return [...others, next].sort(
        (a, b) => ROLE_KEYS.indexOf(a.key) - ROLE_KEYS.indexOf(b.key),
      );
    });
  };

  const cancelEdit = () => {
    if (!active) return;
    setAccessEdits({});
    stopEditing();
  };

  const toggleAccess = (appName: string, access: boolean) => {
    setAccessEdits((prev) => ({ ...prev, [appName.toLowerCase()]: access }));
  };

  const saveProfile = () => {
    if (!selected || !active) return;
    const desired = desiredAppGrantsFromAccess(appRows);
    const owned = appKeysForApps(catalogApps.map((app) => app.appName));
    const patch = diffRoleGrants(desired, grantKeys, owned);
    if (patch.length === 0) {
      toast({ title: 'No hay cambios para guardar.', type: 'success' });
      stopEditing();
      return;
    }

    startTransition(async () => {
      try {
        await replaceRolePermissions(selected, patch);
        await refreshRole(selected);
        stopEditing();
        toast({ title: 'Perfil actualizado.', type: 'success' });
      } catch (err) {
        const msg =
          err && typeof err === 'object' && 'message' in err
            ? String((err as SetupApiError).message)
            : 'No se pudo guardar el perfil.';
        toast({ title: msg, type: 'error' });
      }
    });
  };

  const appsWithAccess = appRows.filter((r) => r.access).length;

  return (
    <div className="space-y-6">
      <header>
        <nav className="mb-2 text-xs text-text-muted" aria-label="Migas">
          <Link href="/setup" className="hover:text-primary">
            Configuración
          </Link>
          <span className="mx-1.5">/</span>
          <Link href="/setup/administracion" className="hover:text-primary">
            Administración
          </Link>
          <span className="mx-1.5">/</span>
          <span className="text-text-muted">Usuario</span>
          <span className="mx-1.5">/</span>
          {active ? (
            <>
              <button
                type="button"
                onClick={() => {
                  stopEditing();
                  setSelected(null);
                  router.push('/setup/administracion/profiles');
                }}
                className="hover:text-primary"
              >
                Profiles
              </button>
              <span className="mx-1.5">/</span>
              <span className="font-semibold text-text-main">
                {ROLE_LABELS[active.key]}
              </span>
            </>
          ) : (
            <span className="font-semibold text-text-main">Profiles</span>
          )}
        </nav>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-text-main">
              {active ? ROLE_LABELS[active.key] : 'Profiles'}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-text-muted">
              {active
                ? 'Qué Apps de Vantegrate puede abrir este perfil. Los permisos de objeto se gestionan en Permission Sets.'
                : 'Perfiles de la organización. Definí el acceso a cada App de Vantegrate.'}
            </p>
          </div>
          {active ? (
            <div className="flex flex-wrap gap-2">
              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={cancelEdit}
                    disabled={pending}
                    className={btnSecondary}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={saveProfile}
                    disabled={pending}
                    className={btnPrimary}
                  >
                    {pending ? 'Guardando…' : 'Guardar'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  disabled={pending || catalogApps.length === 0}
                  className={btnPrimary}
                >
                  Editar
                </button>
              )}
            </div>
          ) : null}
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <ul className="h-fit overflow-hidden rounded-xl border border-border-subtle bg-surface">
          {ROLE_KEYS.map((key) => {
            const role = roles.find((r) => r.key === key);
            const isActive = selected === key;
            return (
              <li
                key={key}
                className="border-b border-border-subtle last:border-b-0"
              >
                <button
                  type="button"
                  onClick={() => selectRole(key)}
                  className={`flex w-full flex-col items-start px-3 py-2.5 text-left transition-colors ${
                    isActive
                      ? 'bg-primary-soft text-primary'
                      : 'text-text-main hover:bg-surface-alt'
                  }`}
                >
                  <span className="text-sm font-semibold">
                    {ROLE_LABELS[key]}
                  </span>
                  <span className="font-mono text-[11px] opacity-70">
                    {key}
                  </span>
                  {role && selected === key && appRows.length > 0 ? (
                    <span className="mt-0.5 text-[11px] opacity-70">
                      {appsWithAccess} de {appRows.length} Apps
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>

        <div className="min-w-0 space-y-5">
          {!active ? (
            <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
              <h2 className="text-sm font-semibold text-text-main">
                Elegí un perfil
              </h2>
              <p className="mx-auto mt-1 max-w-md text-xs text-text-muted">
                Seleccioná Administrador, Operador o Visor para ver qué Apps
                puede abrir. La asignación a personas se hace desde{' '}
                <Link
                  href="/setup/administracion/permission-sets"
                  className="font-semibold text-primary hover:underline"
                >
                  Permission Sets
                </Link>
                .
              </p>
            </div>
          ) : catalogApps.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-sm text-text-muted">
              Cargando Apps de Vantegrate…
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <caption className="sr-only">
                  Acceso a Apps de Vantegrate para {ROLE_LABELS[active.key]}
                </caption>
                <thead>
                  <tr className="border-b border-border-subtle bg-surface-alt">
                    <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                      App
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                      Tabs
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-center font-semibold text-text-main"
                    >
                      Acceso
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {appRows.map((row) => (
                    <tr
                      key={row.appName}
                      className="border-b border-border-subtle last:border-0"
                    >
                      <th
                        scope="row"
                        className="px-4 py-3 font-semibold text-text-main"
                      >
                        {row.appLabel}
                        <span className="mt-0.5 block font-mono text-[11px] font-normal text-text-muted">
                          {row.appName}
                        </span>
                      </th>
                      <td className="px-4 py-3 text-text-muted">
                        {row.tabCount} tab{row.tabCount === 1 ? '' : 's'}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={row.access}
                          disabled={pending || !editing}
                          aria-label={`Acceso a ${row.appLabel}`}
                          onChange={(e) =>
                            toggleAccess(row.appName, e.target.checked)
                          }
                          className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!editing ? (
                <p className="border-t border-border-subtle px-4 py-2 text-[11px] text-text-muted">
                  Vista previa — Editar para cambiar el acceso.
                </p>
              ) : (
                <p className="border-t border-border-subtle px-4 py-2 text-[11px] text-text-muted">
                  Al guardar, Acceso deja la App visible en el launcher; sin
                  acceso la oculta. Los tabs se configuran en Permission Sets.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
