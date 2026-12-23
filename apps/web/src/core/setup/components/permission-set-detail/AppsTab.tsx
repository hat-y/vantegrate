'use client';

import React, { useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import {
  VANTIOS_SETTING_GRANTS,
  VantiosActionGrantsPane,
  filterVantiosRows,
} from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  appActionsOf,
  featureGrantKey,
  findFeatureForTabSlug,
  type AppActionDef,
  type ConsoleFeatureDef,
} from '../../permissions/featureCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupPicker, SetupSection, setupBtn, setupInput, type SetupPickerItem } from '../ui';
import { TabAccessRow } from './presentation/TabAccessRow';
import { ActionGroup, GridActionRow, TabsHeader } from './presentation/AppGrid';
import { Lock, PanelSection } from './presentation/PanelSection';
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

/** Id of VantiOS in the picker (the other ids are app names). */
export const VANTIOS_APP = 'vantios';

export interface AppsTabProps {
  grants: ReadonlyArray<string>;
  baseGrants: ReadonlyArray<string>;
  tabs: ReadonlyArray<TabCatalogEntry> | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** The VantiOS catalogue, `undefined` where the organization does not have it. */
  vantiosActions: ReadonlyArray<VantiosActionDto> | undefined;
  /** The app on screen; an unknown or missing one falls back to the first. */
  app: string | undefined;
  onSelectApp: (app: string) => void;
  /** Read-only grants: every app can be opened, nothing can be changed. */
  locked?: boolean;
  onChange: (grants: string[]) => void;
}

const CLOSE_NOTE =
  'Al quitar «Puede abrirla» también se quitó «La ve en su menú»: sin acceso a la pestaña no puede aparecer en el menú.';

/**
 * «Apps y acciones»: a picker with the apps (and VantiOS) and, next to it, the one that is open: first
 * its tabs with «Puede abrirla» / «La ve en su menú», then the actions of each tab and of the app
 * itself. A search shows the matching actions of every app at once. Everything edits the same draft.
 */
export function AppsTab({
  grants,
  baseGrants,
  tabs,
  loading,
  failed,
  onRetry,
  vantiosActions,
  app,
  onSelectApp,
  locked = false,
  onChange,
}: AppsTabProps) {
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

  const vantiosRows = vantiosActions ? filterVantiosRows(vantiosActions, query) : null;
  const vantiosCount = vantiosRows ? vantiosRows.settings.length + vantiosRows.groups.length : 0;
  const nothing = searching && shown.length === 0 && vantiosCount === 0;

  const heldBefore = new Set(baseGrants);
  const keysOf = (block: AppBlock) => [
    ...block.rows.flatMap((r) => (r.feature ? r.allActions.map((a) => featureGrantKey(r.feature!.resource, a.action)) : [])),
    ...appActionsOf(block.appName).map((act) => act.key),
  ];
  const changed = (keys: string[]) => keys.some((k) => held.has(k) !== heldBefore.has(k));
  const pickerItem = (id: string, label: string, keys: string[], extraDirty = false): SetupPickerItem => ({
    id,
    label,
    badge: keys.length > 0 ? `${keys.filter((k) => held.has(k)).length} de ${keys.length}` : undefined,
    dirty: extraDirty || changed(keys),
  });
  const items: SetupPickerItem[] = apps.map((block) =>
    pickerItem(
      block.appName,
      block.appLabel,
      keysOf(block),
      block.rows.some(({ tab }) => {
        const now = tabAccessOf(grants, tab);
        const before = tabAccessOf(baseGrants, tab);
        return now.available !== before.available || now.visible !== before.visible;
      }),
    ),
  );
  if (vantiosActions) {
    items.push(
      pickerItem(VANTIOS_APP, 'VantiOS', [
        ...VANTIOS_SETTING_GRANTS.map((g) => g.grantKey),
        ...vantiosActions.map((a) => a.grantKey),
      ]),
    );
  }
  const current = items.some((i) => i.id === app) ? app : items[0]?.id;

  const renderActions = ({ tab, feature, allActions, actions }: TabRow) => {
    if (!feature || actions.length === 0) return null;
    const allowed = allActions.filter((a) => held.has(featureGrantKey(feature.resource, a.action))).length;
    const blocked = !tabAccessOf(grants, tab).available && !openFeatureIds.has(feature.id) && allowed > 0;
    return (
      <ActionGroup
        key={tab.tabId}
        title={`Acciones de ${tab.tabLabel}`}
        warning={
          blocked && !searching ? (
            <p className="flex items-start gap-2 px-3 pt-2 text-sm text-text-main">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden="true" />
              <span>
                Hay {plural(allowed, 'acción permitida', 'acciones permitidas')}, pero no puede abrir la pestaña: no se van a poder usar.
              </span>
            </p>
          ) : undefined
        }
      >
        {actions.map((a) => {
          const key = featureGrantKey(feature.resource, a.action);
          return (
            <GridActionRow
              key={a.action}
              id={`tab-${tab.tabId}-${a.action}`}
              label={a.label}
              hint={FEATURE_ACTION_HINT[feature.resource]?.[a.action]}
              checked={held.has(key)}
              onChange={(next) => onChange(toggleGrant(grants, key, next))}
            />
          );
        })}
      </ActionGroup>
    );
  };

  const renderApp = (block: AppBlock) => {
    const keys = keysOf(block);
    const appNote = notes[`app-${block.appName}`];
    return (
      <PanelSection
        key={block.appName}
        id={`app-${block.appName}`}
        title={block.appLabel}
        hint={
          keys.length > 0
            ? `${keys.filter((k) => held.has(k)).length} de ${keys.length} acciones permitidas`
            : 'Sin acciones para configurar'
        }
        actions={
          keys.length > 0 ? (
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
        {searching || block.rows.length === 0 ? null : (
          <div>
            <TabsHeader />
            {block.rows.map(({ tab }) => {
              const access = tabAccessOf(grants, tab);
              const note = notes[tab.tabId];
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
                </TabAccessRow>
              );
            })}
            <p className="px-3 pt-2 text-sm text-text-muted">Para verla en el menú, primero tiene que poder abrirla.</p>
          </div>
        )}
        {block.rows.map(renderActions)}
        {block.appActions.length > 0 ? (
          <ActionGroup title={`Acciones de ${block.appLabel}`}>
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
              <p role="status" className="pt-2 text-sm text-text-muted">
                {appNote}
              </p>
            ) : null}
          </ActionGroup>
        ) : null}
      </PanelSection>
    );
  };

  const vantiosPane = vantiosActions ? (
    <VantiosActionGrantsPane
      actions={vantiosActions}
      grants={grants}
      query={query}
      onToggle={(key, next) => onChange(toggleGrant(grants, key, next))}
    />
  ) : null;
  const open = apps.find((block) => block.appName === current);

  return (
    <SetupSection
      id="apps-y-acciones"
      title="Qué apps puede usar"
      hint="Elegí una app, definí qué pestañas abre y qué puede hacer en ella. Se guarda con la barra de abajo."
    >
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
        <label className="sr-only" htmlFor="ps-action-search">
          Buscar una acción
        </label>
        <input
          id="ps-action-search"
          type="search"
          data-search="list"
          autoComplete="off"
          placeholder="Buscar en todas las apps, por ejemplo «pedido»"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={`${setupInput} pl-9`}
        />
      </div>
      {searching ? (
        <>
          <p role="status" className="text-sm text-text-muted">
            Con la búsqueda activa, «Permitir todo» y «Quitar todo» afectan solo a las acciones que ves.
          </p>
          <Lock locked={locked}>
            <div className="space-y-8">
              {shown.map(renderApp)}
              {vantiosPane}
            </div>
          </Lock>
        </>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <SetupPicker id="ps-app" label="Apps" items={items} value={current} onChange={onSelectApp} />
          <div className="min-w-0">
            <Lock locked={locked}>{open ? renderApp(open) : current === VANTIOS_APP ? vantiosPane : null}</Lock>
          </div>
        </div>
      )}
      {nothing ? (
        <div className="rounded-xl border border-dashed border-border-subtle p-6 text-center text-sm text-text-muted">
          <p className="font-semibold text-text-main">No encontramos esa acción</p>
          <p>Probá con otra palabra, por ejemplo «pedido» o «factura».</p>
          <button type="button" className={`${setupBtn} mt-3`} onClick={() => setQuery('')}>
            Limpiar búsqueda
          </button>
        </div>
      ) : null}
    </SetupSection>
  );
}
