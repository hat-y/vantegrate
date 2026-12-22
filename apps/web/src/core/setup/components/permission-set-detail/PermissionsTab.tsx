'use client';

import React, { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { objectHasRecordPage } from '@/core/lib/registry/recordPages';
import { grantsToMatrix } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { CONFIG_PAGE_GRANTS, entranceKey, isEntered, setEntered } from '../../permissions/entrances';
import { SwitchRow, setupInput } from '../ui';
import { SensiblePill } from './SensiblePill';
import { LoadFailure } from '../ui/LoadFailure';
import { ActionsBox } from './ActionsBox';
import { AppIndex, type IndexView } from './AppIndex';
import { ScreensBox } from './ScreensBox';
import { appKeys, gatedKeys, SETUP_APP, unlistedGrants, type AppEntry } from './catalogue';
import { appStats, getsInto } from './controls';
import { joinNames } from '../../users/summary';
import { lowerFirst } from '../permission-set-groups/grantPhrase';

/** «Permisos»: the apps of the set and, inside one, its screens, data and actions. */
export function PermissionsTab({
  apps,
  open,
  resource,
  tabs,
  catalog,
  grants,
  baseGrants,
  locked,
  loading,
  onRetry,
  onOpen,
  onChange,
}: {
  apps: ReadonlyArray<AppEntry>;
  /** The app on screen; `null` shows the list. */
  open: AppEntry | null;
  /** An old deep link to a data object: its fields start open. */
  resource?: string;
  tabs: ReadonlyArray<TabCatalogEntry>;
  catalog: SetupObjectCatalog;
  grants: ReadonlyArray<string>;
  baseGrants: ReadonlyArray<string>;
  locked: boolean;
  loading: boolean;
  /** Set when a catalogue could not be loaded. */
  onRetry?: () => void;
  onOpen: (app: string | null, replace?: boolean) => void;
  onChange: (grants: string[]) => void;
}) {
  const [view, setView] = useState<IndexView>({ query: '', access: 'all', sort: null });

  if (loading) return <p className="min-h-40 text-sm text-text-muted">Cargando los permisos…</p>;
  if (onRetry) {
    return <LoadFailure message="No se pudo cargar la lista de permisos. Sin ella no se pueden editar." onRetry={onRetry} />;
  }

  const rows = new Map(grantsToMatrix(grants, catalog.objects).map((r) => [r.resource, r]));
  const unlisted = unlistedGrants(grants, apps);
  const changed = new Set([
    ...grants.filter((g) => !baseGrants.includes(g)),
    ...baseGrants.filter((g) => !grants.includes(g)),
  ]);

  const entranceNote = (app: AppEntry): string | undefined => {
    const pages = app.actions.filter((a) => CONFIG_PAGE_GRANTS.has(a.key) && grants.includes(a.key));
    const read = isEntered(grants, app.id) ? [] : app.screens.filter((s) => s.readOf && getsInto(grants, s, rows));
    const byLink = read.filter((s) => objectHasRecordPage(s.readOf!.apiName ?? ''));
    const needApp = read.filter((s) => !byLink.includes(s));
    const names = (screens: typeof read) => joinNames(screens.map((s) => lowerFirst(s.label)));
    // What waits for the app and is not already named above.
    const named = new Set(needApp.map((s) => s.readOf!.resource));
    const held = gatedKeys(app).filter(
      (k) =>
        k !== entranceKey(app.id) &&
        !CONFIG_PAGE_GRANTS.has(k) &&
        !named.has(k.split(/[.:]/)[0]!) &&
        grants.includes(k),
    );
    const notes = [
      byLink.length > 0 ? `Abre ${names(byLink)} con un enlace, pero no ve la app.` : null,
      needApp.length > 0
        ? byLink.length > 0
          ? `Para ver ${names(needApp)} hace falta la app.`
          : `No ve la app, y para ver ${names(needApp)} la necesita.`
        : null,
      read.length > 0 ? '«En el menú» no tiene efecto así.' : null,
      pages.length > 0 && !isEntered(grants, SETUP_APP)
        ? `Para usar ${pages.map((a) => `«${a.label}»`).join(', ')} hace falta «Administrar Configuración».`
        : null,
      held.length > 0 && !isEntered(grants, app.id) ? 'Hoy tiene permisos adentro que no puede usar.' : null,
    ].filter(Boolean);
    return notes.length > 0 ? notes.join(' ') : undefined;
  };

  return (
    <div className="space-y-4">
      {open ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <button
              type="button"
              onClick={() => onOpen(null)}
              className="inline-flex min-h-11 items-center gap-1 rounded text-sm font-semibold text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-9"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Todas las apps
            </button>
            <label className="flex items-center gap-2 text-sm text-text-muted max-sm:w-full">
              <span className="shrink-0">Ir a</span>
              <select className={`${setupInput} sm:w-auto`} value={open.id} onChange={(e) => onOpen(e.target.value, true)}>
                {apps.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <h2 className="font-display text-base font-semibold text-primary">{open.label}</h2>
          <section aria-label={`Entrada a ${open.label}`} data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-4 sm:p-5 [&>div]:py-0">
            <SwitchRow
              id={`ps-enter-${open.id}`}
              label={open.id === SETUP_APP ? 'Administrar Configuración' : `Abrir ${open.label}`}
              badge={open.id === SETUP_APP ? <SensiblePill /> : undefined}
              hint={
                open.id === SETUP_APP
                  ? 'Entra a Configuración y cambia personas, permisos y datos de la empresa.'
                  : 'Sin esto no la ve, aunque tenga permisos adentro.'
              }
              note={entranceNote(open)}
              checked={isEntered(grants, open.id)}
              disabled={locked}
              onChange={(on) => onChange(setEntered(grants, open.id, on))}
            />
          </section>
          {open.screens.length > 0 ? (
            <ScreensBox
              key={`screens-${open.id}`}
              screens={open.screens}
              tabs={tabs}
              grants={grants}
              catalog={catalog}
              locked={locked}
              initialQuery={view.query}
              initialResource={resource}
              onChange={onChange}
            />
          ) : null}
          {open.actions.length > 0 ? (
            <ActionsBox
              key={`actions-${open.id}`}
              app={open}
              tabs={tabs}
              grants={grants}
              locked={locked}
              initialQuery={view.query}
              onChange={onChange}
            />
          ) : null}
        </>
      ) : (
        <AppIndex
          rows={apps.map((app) => ({
            app,
            stats: appStats(app, grants, rows),
            dirty: appKeys(app).some((k) => changed.has(k)),
          }))}
          view={view}
          onViewChange={setView}
          onOpen={(id) => onOpen(id)}
        />
      )}
      {unlisted.length > 0 ? (
        <p data-testid="unlisted-grants" className="max-w-[56ch] rounded-lg border border-border-subtle bg-surface px-4 py-3 text-sm text-text-main">
          Este conjunto tiene {plural(unlisted.length, 'permiso', 'permisos')} que esta pantalla no muestra. {unlisted.length === 1 ? 'Se conserva' : 'Se conservan'} al guardar.
        </p>
      ) : null}
      <p className="max-w-[48ch] text-sm text-text-muted">
        <span className="font-semibold text-status-warning">En naranja</span>, los permisos delicados: eliminar, ver o
        cambiar lo de todos y lo que no se puede deshacer.
      </p>
    </div>
  );
}
