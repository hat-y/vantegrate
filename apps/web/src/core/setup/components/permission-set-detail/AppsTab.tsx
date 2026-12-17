'use client';

import React, { useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { VantiosActionGrantsPane, filterVantiosRows } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  appActionsOf,
  featureGrantKey,
  findFeatureForTabSlug,
  type AppActionDef,
  type ConsoleFeatureDef,
} from '../../permissions/featureCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupSection, setupBtn, setupInput } from '../ui';
import { TabAccessRow } from './presentation/TabAccessRow';
import { ActionsHeader, GridActionRow, TabsHeader } from './presentation/AppGrid';
import { applyAppAction, missingForAction } from './presentation/appActions';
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

type AppBlock = { appName: string; appLabel: string; rows: TabRow[]; appActions: AppActionDef[] };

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
 * «Apps y acciones»: one block per app (titled with the app name only). Each block is a grid with a
 * header: its tabs are rows with «Puede abrirla» / «La ve en su menú», the actions of a tab sit under
 * it in a «Permitido» column, and the actions of the app itself (not tied to a tab) close the block.
 * VantiOS has its own section after the apps. Everything edits the same draft.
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
  const openFeatureIds = new Set<string>();
  for (const tab of tabs) {
    const feat = findFeatureForTabSlug(tab.tabSlug);
    if (feat && tabAccessOf(grants, tab).available) {
      openFeatureIds.add(feat.id);
    }
  }
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const hay = (parts: string[]) => parts.join(' ').toLowerCase().includes(q);

  // One block per app, in the order the apps first appear; each of its tabs is a row inside it.
  const apps: AppBlock[] = [];
  for (const tab of tabs) {
    const feature: ConsoleFeatureDef | undefined = findFeatureForTabSlug(tab.tabSlug);
    const allActions = feature?.actions ?? [];
    const actions = allActions.filter(
      (a) =>
        !searching ||
        hay([a.label, FEATURE_ACTION_HINT[feature!.resource]?.[a.action] ?? '', tab.tabLabel]),
    );
    let block = apps.find((x) => x.appName === tab.appName);
    if (!block) {
      // The app's own actions (not tied to a tab) render once in its block, whatever its tabs are.
      const own = appActionsOf(tab.appName).filter((act) => !searching || hay([act.label, act.hint]));
      block = { appName: tab.appName, appLabel: tab.appLabel, rows: [], appActions: [...own] };
      apps.push(block);
    }
    if (searching && actions.length === 0) continue;
    block.rows.push({ tab, feature, allActions, actions });
  }
  const shown = searching ? apps.filter((b) => b.rows.length > 0 || b.appActions.length > 0) : apps;

  const setAll = (block: AppBlock, on: boolean) => {
    const keys = [
      ...block.rows.flatMap((r) => (r.feature ? r.actions.map((a) => featureGrantKey(r.feature!.resource, a.action)) : [])),
      ...block.appActions.map((act) => act.key),
    ];
    onChange(setGrantsOn(grants, keys, on));
  };

  const vantiosShown = vantiosActions !== undefined;
  const vantiosRows = vantiosActions ? filterVantiosRows(vantiosActions, query) : null;
  const vantiosCount = vantiosRows ? vantiosRows.settings.length + vantiosRows.groups.length : 0;
  const nothing = searching && shown.length === 0 && vantiosCount === 0;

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

      {shown.map((block) => {
        const withActions = block.rows.filter((r) => r.feature);
        const ownAll = appActionsOf(block.appName);
        const total = withActions.reduce((n, r) => n + r.allActions.length, 0) + ownAll.length;
        const on =
          withActions.reduce(
            (n, r) => n + r.allActions.filter((a) => held.has(featureGrantKey(r.feature!.resource, a.action))).length,
            0,
          ) + ownAll.filter((act) => held.has(act.key)).length;
        const hasActions = total > 0;
        const appNote = notes[`app-${block.appName}`];
        return (
          <SetupSection
            key={block.appName}
            id={`app-${block.appName}`}
            title={block.appLabel}
            hint={hasActions ? `${on} de ${total} permitidas` : 'Sin acciones para configurar'}
            actions={
              hasActions ? (
                <>
                  <button type="button" className={setupBtn} onClick={() => setAll(block, true)}>
                    Permitir todo
                  </button>
                  <button type="button" className={setupBtn} onClick={() => setAll(block, false)}>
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
              {searching ? null : <TabsHeader />}
              {block.rows.map(({ tab, feature, allActions, actions }) => {
                const access = tabAccessOf(grants, tab);
                const idBase = `tab-${tab.tabId}`;
                const allowed = feature
                  ? allActions.filter((a) => held.has(featureGrantKey(feature.resource, a.action))).length
                  : 0;
                const note = notes[tab.tabId];
                const actionRows = feature
                  ? actions.map((a) => (
                      <GridActionRow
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
                      <ActionsHeader title={tab.tabLabel} />
                      {actionRows}
                    </div>
                  );
                }
                return (
                  <TabAccessRow
                    key={tab.tabId}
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
                      <p role="status" className="px-3 pt-2 text-sm text-text-muted">
                        {note}
                      </p>
                    ) : null}
                    {feature && !access.available && !openFeatureIds.has(feature.id) && allowed > 0 ? (
                      <p className="flex items-start gap-2 px-3 pt-2 text-sm text-text-main">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden="true" />
                        <span>
                          Hay {plural(allowed, 'acción permitida', 'acciones permitidas')}, pero no puede abrir la pestaña: no se van a poder usar.
                        </span>
                      </p>
                    ) : null}
                    {actionRows ? (
                      <div className="mt-2">
                        <ActionsHeader title={`Acciones de ${tab.tabLabel}`} />
                        {actionRows}
                      </div>
                    ) : null}
                  </TabAccessRow>
                );
              })}
              {block.appActions.length > 0 ? (
                <div className={searching ? 'pt-2' : 'border-t border-border-subtle pt-3'}>
                  <ActionsHeader title={`Acciones de ${block.appLabel}`} />
                  {block.appActions.map((act) => {
                    const missing = missingForAction(grants, act);
                    const isOn = held.has(act.key);
                    return (
                      <GridActionRow
                        key={act.key}
                        id={`app-${block.appName}-${act.key.replace(/[^a-z0-9]+/gi, '-')}`}
                        label={act.label}
                        hint={act.hint}
                        sensitive={act.sensitive}
                        checked={isOn}
                        disabled={!isOn && missing.length > 0}
                        note={!isOn && missing.length > 0 ? `Necesita «${missing.join('», «')}».` : undefined}
                        onChange={(next) => {
                          const out = applyAppAction(grants, act, next);
                          onChange(out.grants);
                          setNotes((prev) => ({
                            ...prev,
                            [`app-${block.appName}`]:
                              out.removed.length > 0
                                ? `Al quitar «${act.label}» también se quitó: ${out.removed.join(', ')}.`
                                : '',
                          }));
                        }}
                      />
                    );
                  })}
                  {appNote ? (
                    <p role="status" className="px-3 pt-2 text-sm text-text-muted">
                      {appNote}
                    </p>
                  ) : null}
                </div>
              ) : null}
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
