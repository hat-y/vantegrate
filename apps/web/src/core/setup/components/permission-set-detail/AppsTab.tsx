'use client';

import React, { useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { VantiosActionGrantsPane, filterVantiosRows } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  featureGrantKey,
  findFeatureForTabSlug,
  type ConsoleFeatureDef,
} from '../../permissions/featureCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupSection, setupBtn, setupInput } from '../ui';
import { TabAccessRow } from './presentation/TabAccessRow';
import { ActionSwitchRow } from './ActionSwitchRow';
import {
  FEATURE_ACTION_HINT,
  setGrantsOn,
  setTabAccess,
  tabAccessOf,
  toggleGrant,
} from './model';

type TabRow = {
  tab: TabCatalogEntry;
  feature: ConsoleFeatureDef | undefined;
  allActions: ReadonlyArray<{ action: string; label: string }>;
  actions: ReadonlyArray<{ action: string; label: string }>;
};

export interface AppsTabProps {
  grants: ReadonlyArray<string>;
  tabs: ReadonlyArray<TabCatalogEntry> | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** The VantiOS catalogue, `undefined` where the organization does not have it. */
  vantiosActions: ReadonlyArray<VantiosActionDto> | undefined;
  onChange: (grants: string[]) => void;
}

const CLOSE_NOTE =
  'Al quitar «Puede abrirla» también se quitó «La ve en su menú»: sin acceso a la pestaña no puede aparecer en el menú.';

/**
 * «Apps y acciones»: one block per app (titled with the app name only); each of its tabs is a row
 * with «Puede abrirla» / «La ve en su menú» followed by the actions of the tab, and apart what
 * VantiOS can do. Everything edits the same draft.
 */
export function AppsTab({ grants, tabs, loading, failed, onRetry, vantiosActions, onChange }: AppsTabProps) {
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});

  if (loading) return <p className="text-sm text-text-muted">Cargando las apps…</p>;
  if (failed || !tabs) {
    return (
      <div role="alert" className="space-y-3 rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger">
        <p>No se pudo cargar la lista de apps y pestañas. Sin ella no se pueden editar.</p>
        <button type="button" className={setupBtn} onClick={onRetry}>
          Reintentar
        </button>
      </div>
    );
  }

  const held = new Set(grants);
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const hay = (parts: string[]) => parts.join(' ').toLowerCase().includes(q);

  // One block per app, in the order the apps first appear; each of its tabs is a row inside it.
  const apps: Array<{ appName: string; appLabel: string; rows: TabRow[] }> = [];
  for (const tab of tabs) {
    const feature: ConsoleFeatureDef | undefined = findFeatureForTabSlug(tab.tabSlug);
    const allActions = feature?.actions ?? [];
    const actions = allActions.filter(
      (a) =>
        !searching ||
        hay([a.label, FEATURE_ACTION_HINT[feature!.resource]?.[a.action] ?? '', tab.tabLabel]),
    );
    if (searching && actions.length === 0) continue;
    let block = apps.find((x) => x.appName === tab.appName);
    if (!block) {
      block = { appName: tab.appName, appLabel: tab.appLabel, rows: [] };
      apps.push(block);
    }
    block.rows.push({ tab, feature, allActions, actions });
  }

  const setAll = (rows: TabRow[], on: boolean) => {
    const keys = rows.flatMap((r) => (r.feature ? r.actions.map((a) => featureGrantKey(r.feature!.resource, a.action)) : []));
    onChange(setGrantsOn(grants, keys, on));
  };

  const vantiosShown = vantiosActions !== undefined;
  const vantiosRows = vantiosActions ? filterVantiosRows(vantiosActions, query) : null;
  const vantiosCount = vantiosRows ? vantiosRows.settings.length + vantiosRows.groups.length : 0;
  const nothing = searching && apps.length === 0 && vantiosCount === 0;

  return (
    <div className="space-y-4">
      <SetupSection
        id="apps-y-acciones"
        title="Apps y acciones"
        hint="Qué apps puede abrir y qué puede hacer en cada una. Todo se guarda junto con «Guardar cambios»."
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
          <label className="sr-only" htmlFor="ps-action-search">
            Buscar una acción
          </label>
          <input
            id="ps-action-search"
            type="search"
            autoComplete="off"
            placeholder="Buscar una acción, por ejemplo «pedido»"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${setupInput} pl-9`}
          />
        </div>
        {searching ? (
          <p role="status" className="text-sm text-text-muted">
            Con la búsqueda activa, «Permitir todo» y «Quitar todo» afectan solo a las acciones que ves.
          </p>
        ) : null}
      </SetupSection>

      {apps.map((block) => {
        const withActions = block.rows.filter((r) => r.feature);
        const total = withActions.reduce((n, r) => n + r.allActions.length, 0);
        const on = withActions.reduce(
          (n, r) => n + r.allActions.filter((a) => held.has(featureGrantKey(r.feature!.resource, a.action))).length,
          0,
        );
        return (
          <SetupSection
            key={block.appName}
            id={`app-${block.appName}`}
            title={block.appLabel}
            hint={withActions.length > 0 ? `${on} de ${total} permitidas` : 'Sin acciones para configurar'}
            actions={
              withActions.length > 0 ? (
                <>
                  <button type="button" className={setupBtn} onClick={() => setAll(block.rows, true)}>
                    Permitir todo
                  </button>
                  <button type="button" className={setupBtn} onClick={() => setAll(block.rows, false)}>
                    Quitar todo
                  </button>
                </>
              ) : undefined
            }
          >
            {searching ? null : (
              <p className="text-sm text-text-muted">Para verla en el menú, primero tiene que poder abrirla.</p>
            )}
            <div>
              {block.rows.map(({ tab, feature, allActions, actions }) => {
                const access = tabAccessOf(grants, tab);
                const idBase = `tab-${tab.tabId}`;
                const allowed = feature
                  ? allActions.filter((a) => held.has(featureGrantKey(feature.resource, a.action))).length
                  : 0;
                const note = notes[tab.tabId];
                const actionRows = feature
                  ? actions.map((a) => (
                      <ActionSwitchRow
                        key={a.action}
                        id={`${idBase}-${a.action}`}
                        label={a.label}
                        hint={FEATURE_ACTION_HINT[feature.resource]?.[a.action]}
                        checked={held.has(featureGrantKey(feature.resource, a.action))}
                        onChange={(next) => onChange(toggleGrant(grants, featureGrantKey(feature.resource, a.action), next))}
                      />
                    ))
                  : null;
                if (searching) {
                  return (
                    <div key={tab.tabId} role="group" aria-label={tab.tabLabel} className="pt-2">
                      <h3 className="text-base font-semibold text-text-main">{tab.tabLabel}</h3>
                      {actionRows}
                    </div>
                  );
                }
                return (
                  <TabAccessRow
                    key={tab.tabId}
                    id={idBase}
                    label={tab.tabLabel}
                    available={access.available}
                    visible={access.visible}
                    onAvailable={(next) => {
                      const hadVisible = access.visible;
                      onChange(setTabAccess(grants, tab, { available: next, visible: next && access.visible }));
                      setNotes((prev) => ({ ...prev, [tab.tabId]: !next && hadVisible ? CLOSE_NOTE : '' }));
                    }}
                    onVisible={(next) => {
                      onChange(setTabAccess(grants, tab, { available: access.available, visible: next }));
                      setNotes((prev) => ({ ...prev, [tab.tabId]: '' }));
                    }}
                  >
                    {note ? (
                      <p role="status" className="pt-2 text-sm text-text-muted">
                        {note}
                      </p>
                    ) : null}
                    {feature && !access.available && allowed > 0 ? (
                      <p className="flex items-start gap-2 pt-2 text-sm text-text-main">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden="true" />
                        <span>
                          Hay {plural(allowed, 'acción permitida', 'acciones permitidas')}, pero no puede abrir la pestaña: no se van a poder usar.
                        </span>
                      </p>
                    ) : null}
                    {actionRows ? <div className="mt-1 pl-4">{actionRows}</div> : null}
                  </TabAccessRow>
                );
              })}
            </div>
          </SetupSection>
        );
      })}

      {vantiosShown ? (
        <VantiosActionGrantsPane
          actions={vantiosActions}
          grants={grants}
          query={query}
          onToggle={(key, next) => onChange(toggleGrant(grants, key, next))}
        />
      ) : null}

      {nothing ? (
        <div className="rounded-xl border border-dashed border-border-subtle bg-surface p-6 text-center text-sm text-text-muted">
          <p className="font-semibold text-text-main">No encontramos esa acción</p>
          <p>Probá con otra palabra, por ejemplo «pedido» o «factura».</p>
          <button type="button" className={`${setupBtn} mt-3`} onClick={() => setQuery('')}>
            Limpiar búsqueda
          </button>
        </div>
      ) : null}
    </div>
  );
}
