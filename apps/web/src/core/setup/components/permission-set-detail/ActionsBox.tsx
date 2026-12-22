'use client';

import React, { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { findFeatureForTabSlug } from '../../permissions/featureCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupFilter, SetupList, SetupRowCard, SetupSearch, SetupSwitch, setupBtn } from '../ui';
import { setGrantsOn, tabAccessOf, toggleGrant } from './model';
import { applyAppAction, missingForAction } from './presentation/appActions';
import { SETUP_APP, VANTIOS_APP, matches, type ActionEntry, type AppEntry } from './catalogue';
import { SHOW_OPTIONS, type Show } from './ScreensBox';
import { SensiblePill } from './ActionSwitchRow';

/** «Acciones» of one app: what is done with a button, one grant per row. */
export function ActionsBox({
  app,
  tabs,
  grants,
  locked,
  initialQuery,
  onChange,
}: {
  app: AppEntry;
  /** Every screen of every app: a console opened from another app still counts. */
  tabs: ReadonlyArray<TabCatalogEntry>;
  grants: ReadonlyArray<string>;
  locked: boolean;
  initialQuery: string;
  onChange: (grants: string[]) => void;
}) {
  const [query, setQuery] = useState(() =>
    app.actions.some((a) => matches(initialQuery, a.label, a.hint)) ? initialQuery : '',
  );
  const [show, setShow] = useState<Show>('all');
  const [note, setNote] = useState('');
  const held = new Set(grants);

  const shown = app.actions.filter((a) => {
    if (!matches(query, a.label, a.hint, a.group)) return false;
    if (show === 'has') return held.has(a.key);
    if (show === 'hasNot') return !held.has(a.key);
    return show !== 'sensitive' || a.sensitive;
  });

  const open = new Set(
    tabs.filter((t) => tabAccessOf(grants, t).available).map((t) => findFeatureForTabSlug(t.tabSlug)?.id),
  );
  const unusable = app.actions.filter((a) => a.feature && !open.has(a.feature) && held.has(a.key)).length;

  const toggle = (action: ActionEntry, on: boolean) => {
    if (!action.appAction) {
      onChange(toggleGrant(grants, action.key, on));
      return setNote('');
    }
    const out = applyAppAction(grants, action.appAction, on);
    onChange(out.grants);
    setNote(out.removed.length > 0 ? `Al quitar «${action.label}» también se quitó: ${out.removed.join(', ')}.` : '');
  };

  const needs = (action: ActionEntry) =>
    action.appAction && !held.has(action.key) ? missingForAction(grants, action.appAction) : [];

  const name = (action: ActionEntry) => (
    <span className="min-w-0">
      <span className="flex flex-wrap items-center gap-2 font-semibold text-text-main">
        <span id={`ps-action-${action.key}`}>{action.label}</span>
        {action.sensitive ? <SensiblePill /> : null}
      </span>
      <span className="block text-xs text-text-muted">{action.group}</span>
    </span>
  );
  const what = (action: ActionEntry) => (
    <span className="block text-text-muted">
      {action.hint}
      {needs(action).length > 0 ? <span className="block">Necesita «{needs(action).join('», «')}».</span> : null}
    </span>
  );
  const control = (action: ActionEntry) => (
    <SetupSwitch
      compact
      labelledBy={`ps-action-${action.key}`}
      checked={held.has(action.key)}
      disabled={locked || needs(action).length > 0}
      onChange={(next) => toggle(action, next)}
    />
  );

  const columns: DataTableColumn<ActionEntry>[] = [
    { key: 'action', header: 'Acción', minWidth: 200, rowHeader: true, cellClassName: '!whitespace-normal', cell: name },
    { key: 'what', header: 'Qué permite', minWidth: 220, cellClassName: '!whitespace-normal', cell: what },
    { key: 'on', header: 'Permitida', width: 168, align: 'right', cell: (a) => <span className="flex justify-end">{control(a)}</span> },
  ];
  const allowShown = () => {
    let next = [...grants];
    let waiting = shown.filter((a) => !held.has(a.key));
    for (;;) {
      const ready = waiting.filter((a) => !a.appAction || missingForAction(next, a.appAction).length === 0);
      if (ready.length === 0) break;
      next = setGrantsOn(next, ready.map((a) => a.key), true);
      waiting = waiting.filter((a) => !ready.includes(a));
    }
    onChange(next);
    setNote(
      waiting.length > 0
        ? `No se ${waiting.length === 1 ? 'permitió' : 'permitieron'} ${waiting.map((a) => `«${a.label}»`).join(', ')}: ${waiting.length === 1 ? 'necesita' : 'necesitan'} otra acción que no está permitida.`
        : '',
    );
  };
  const removeShown = () => {
    onChange(setGrantsOn(grants, shown.map((a) => a.key), false));
    setNote('');
  };

  return (
    <SetupList
      id="acciones"
      title="Acciones"
      hint={
        app.id === VANTIOS_APP
          ? 'Solo funcionan si además puede entrar a la pantalla. VantiOS solo lee lo que la persona ya puede ver.'
          : 'Lo que se hace con un botón, además de ver o editar datos.'
      }
      count={`${shown.filter((a) => held.has(a.key)).length} de ${shown.length} permitidas`}
      filters={
        <>
          <SetupSearch id="ps-action-find" label="Buscar una acción" placeholder="Buscar una acción" value={query} onChange={setQuery} />
          <SetupFilter id="ps-action-show" label="Mostrar" value={show} onChange={(v) => setShow(v as Show)} options={SHOW_OPTIONS} />
          {app.id !== VANTIOS_APP && app.id !== SETUP_APP && !locked ? (
            <>
              <button type="button" className={setupBtn} onClick={allowShown}>
                Permitir todo
              </button>
              <button type="button" className={setupBtn} onClick={removeShown}>
                Quitar todo
              </button>
            </>
          ) : null}
        </>
      }
    >
      {unusable > 0 ? (
        <p className="flex items-start gap-2 border-b border-border-subtle px-4 py-3 text-sm text-text-main sm:px-5">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" aria-hidden="true" />
          Hay {plural(unusable, 'acción permitida', 'acciones permitidas')}, pero no puede entrar a la pantalla: no se van a
          poder usar.
        </p>
      ) : null}
      <DataTable
        rows={shown}
        columns={columns}
        rowKey={(a) => a.key}
        ariaLabel="Acciones"
        renderMobileCard={(a) => <SetupRowCard dense title={name(a)} lines={[what(a)]} aside={control(a)} />}
        emptyNode={<p className="p-6 text-center text-sm text-text-muted">Ninguna acción coincide.</p>}
      />
      <p role="status" className={note ? 'border-t border-border-subtle px-4 py-3 text-sm text-text-muted sm:px-5' : 'sr-only'}>
        {note}
      </p>
    </SetupList>
  );
}
