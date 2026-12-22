'use client';

import React, { useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction, type ObjectMatrixRow } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { findObjectTabs, type TabCatalogEntry } from '../../permissions/tabCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupFilter, SetupList, SetupSearch, setupInput } from '../ui';
import {
  PERM_LABEL,
  applyObjectRow,
  isOn,
  levelLabel,
  missingDependencies,
  objectRowOf,
  readsRecords,
  rowWithLevel,
  rowWithPermission,
  setTabAccess,
  type AccessLevel,
} from './model';
import { matches, type ScreenEntry } from './catalogue';
import {
  ENTRY_LABEL,
  RECORDS_LABEL,
  entryAccess,
  entryOf,
  fieldsSummary,
  getsInto,
  recordsNeeds,
  recordsOf,
  rowWithRecords,
  type Entry,
  type Records,
} from './controls';
import { ObjectPanel } from './ObjectPanel';

export type Show = 'all' | 'has' | 'hasNot' | 'sensitive';

export const SHOW_OPTIONS = [
  { value: 'all', label: 'Todo' },
  { value: 'has', label: 'Solo lo que tiene' },
  { value: 'hasNot', label: 'Solo lo que no tiene' },
  { value: 'sensitive', label: 'Los delicados' },
] as const;

const DATA_ACTIONS: ReadonlyArray<ObjectMatrixAction> = OBJECT_MATRIX_ACTIONS.slice(0, 4);
const link =
  'inline-flex min-h-11 min-w-11 items-center rounded text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-6';

function join(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
}

function fieldsNote(changed: number, downgraded: number): string {
  if (downgraded > 0) return ` ${plural(downgraded, 'campo pasó', 'campos pasaron')} de Editar a Ver.`;
  return changed > 0 ? ` ${plural(changed, 'campo se ajustó', 'campos se ajustaron')} al nuevo acceso.` : '';
}

const caption = 'block text-xs text-text-muted';

/** «Pantallas y datos» of one app: who gets into each screen and what they do with its data. */
export function ScreensBox({
  screens,
  tabs,
  grants,
  catalog,
  locked,
  initialQuery,
  initialResource,
  onChange,
}: {
  screens: ReadonlyArray<ScreenEntry>;
  /** Every screen of every app: one object can have screens in several. */
  tabs: ReadonlyArray<TabCatalogEntry>;
  grants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog;
  locked: boolean;
  initialQuery: string;
  initialResource?: string;
  onChange: (grants: string[]) => void;
}) {
  const [query, setQuery] = useState(() =>
    screens.some((s) => matches(initialQuery, s.label, s.object?.label ?? '')) ? initialQuery : '',
  );
  const [show, setShow] = useState<Show>('all');
  const [fieldsOf, setFieldsOf] = useState(initialResource);
  const [opened, setOpened] = useState<string>();
  const [note, setNote] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);

  const rowOf = (screen: ScreenEntry) =>
    screen.object ? objectRowOf(grants, catalog, screen.object.resource) : undefined;
  const reading = new Map(
    screens.flatMap((s) => {
      const row = s.readOf && objectRowOf(grants, catalog, s.readOf.resource);
      return row ? [[row.resource, row] as const] : [];
    }),
  );
  const has = (screen: ScreenEntry) => {
    const row = rowOf(screen);
    return getsInto(grants, screen, reading) || (row ? OBJECT_MATRIX_ACTIONS.some((a) => isOn(row, a)) : false);
  };
  const shown = screens.filter((screen) => {
    if (!matches(query, screen.label, screen.object?.label ?? '', ...screen.fields.map((f) => f.fieldLabel))) return false;
    if (show === 'has') return has(screen);
    if (show === 'hasNot') return !has(screen);
    if (show === 'sensitive') {
      const row = rowOf(screen);
      return !!row && (row.canDelete || row.canViewAll || row.canModifyAll);
    }
    return true;
  });

  // Reading an object is what shows its screens, so turning «Ver» on puts all of them in the menu and
  // off takes all of them out. `menuNote` names the ones outside the row being changed.
  const commit = (screen: ScreenEntry, row: ObjectMatrixRow, next: ObjectMatrixRow) => {
    const out = applyObjectRow(grants, catalog, row.resource, next);
    const reads = readsRecords(next);
    let after = out.grants;
    const also: string[] = [];
    if (reads !== readsRecords(row)) {
      for (const [tab, object] of findObjectTabs(tabs, catalog.objects)) {
        if (object.resource !== row.resource) continue;
        const own = tab.appName === screen.tab?.appName && tab.tabSlug === screen.tab.tabSlug;
        // What the screen showed before: without reading, nothing was in the menu.
        if (!own && (reads ? entryOf(grants, tab) !== 'menu' : entryOf(grants, tab) === 'menu')) {
          also.push(`${tab.tabLabel} (${tab.appLabel})`);
        }
        after = setTabAccess(after, tab, { available: reads, visible: reads });
      }
    }
    onChange(after);
    const menuNote = also.length > 0 ? ` También pasó «En el menú» a ${reads ? 'Sí' : 'No'} en ${join(also)}.` : '';
    return { ...out, menuNote };
  };

  const togglePerm = (screen: ScreenEntry, row: ObjectMatrixRow, action: ObjectMatrixAction, on: boolean) => {
    const { row: next, removed } = rowWithPermission(row, action, on);
    const out = commit(screen, row, next);
    const also =
      removed.length > 0
        ? `También se quitó ${join(removed.map((a) => PERM_LABEL[a]))} porque dependía de «${PERM_LABEL[action]}».`
        : '';
    setNote(`${also}${fieldsNote(out.fieldsChanged, out.fieldsDowngraded)}${out.menuNote}`.trim());
  };

  const chooseLevel = (screen: ScreenEntry, row: ObjectMatrixRow, level: AccessLevel) => {
    const next = rowWithLevel(row, level);
    const out = commit(screen, row, next);
    const names = OBJECT_MATRIX_ACTIONS.filter((a) => isOn(next, a)).map((a) => PERM_LABEL[a]);
    setNote(
      `Elegiste «${levelLabel(level)}»: ${
        names.length > 0 ? `se marcaron ${join(names)}.` : 'se desmarcaron todos los permisos.'
      }${fieldsNote(out.fieldsChanged, out.fieldsDowngraded)}${out.menuNote}`,
    );
  };

  const inMenu = (screen: ScreenEntry) =>
    !!screen.tab && getsInto(grants, screen, reading) && entryOf(grants, screen.tab) === 'menu';

  const entrySelect = (screen: ScreenEntry) => {
    const { tab, readOf } = screen;
    if (!tab) return <span className="text-text-muted">Sin pantalla propia</span>;
    const blocked = !!readOf && !getsInto(grants, screen, reading);
    const why = blocked ? `ps-menu-why-${tab.appName}-${tab.tabSlug}` : undefined;
    const value: Entry = readOf ? (inMenu(screen) ? 'menu' : 'no') : entryOf(grants, tab);
    return (
      <span className="block">
        <span className={caption} aria-hidden="true">
          {readOf ? 'En el menú' : 'Puede entrar'}
        </span>
        <select
          aria-label={readOf ? `En el menú: ${screen.label}` : `Puede entrar a ${screen.label}`}
          aria-describedby={why}
          className={setupInput}
          disabled={locked || blocked}
          value={value}
          onChange={(e) => {
            onChange(setTabAccess(grants, tab, entryAccess(e.target.value as Entry)));
            setNote('');
          }}
        >
          {(Object.keys(ENTRY_LABEL) as Entry[])
            .filter((id) => !readOf || id !== 'hidden')
            .map((id) => (
              <option key={id} value={id}>
                {ENTRY_LABEL[id]}
              </option>
            ))}
        </select>
        {blocked ? (
          <span id={why} className={`${caption} whitespace-normal`}>
            {screen.object ? 'Primero marcá Ver' : `Primero marcá Ver en «${readOf.label}»`}
          </span>
        ) : null}
      </span>
    );
  };

  const permBox = (screen: ScreenEntry, action: ObjectMatrixAction) => {
    const row = rowOf(screen);
    if (!row) return <span className="text-text-muted">—</span>;
    const missing = missingDependencies(row, action);
    const blocked = missing.length > 0 && !isOn(row, action);
    return (
      <label className="inline-grid size-11 place-items-center sm:size-6">
        <input
          type="checkbox"
          aria-label={`${PERM_LABEL[action]} ${row.label}`}
          checked={isOn(row, action)}
          disabled={locked || blocked}
          title={
            blocked
              ? `Primero marcá ${join(missing.map((d) => PERM_LABEL[d]))}`
              : action === 'delete'
                ? 'Permiso delicado: elimina datos y no se puede deshacer.'
                : undefined
          }
          onChange={(e) => togglePerm(screen, row, action, e.target.checked)}
          className={`size-4 ${action === 'delete' ? 'accent-status-warning' : 'accent-primary'}`}
        />
      </label>
    );
  };

  const recordsSelect = (screen: ScreenEntry) => {
    const row = rowOf(screen);
    if (!row) return <span className="text-text-muted">Solo pantalla</span>;
    const current = recordsOf(row);
    return (
      <select
        aria-label={`Registros de ${row.label}`}
        title={current === 'own' ? undefined : 'Permiso delicado: ve o cambia los registros de otras personas.'}
        className={`${setupInput} ${current === 'own' ? '' : '!border-status-warning'}`}
        disabled={locked}
        value={current}
        onChange={(e) => {
          const next = e.target.value as Records;
          const out = commit(screen, row, rowWithRecords(row, next));
          const removed =
            current === 'modify_only' && next !== 'modify' ? `En «${row.label}» se quitó «Modificar los de todos».` : '';
          setNote(`${removed}${out.menuNote}`.trim());
        }}
      >
        {(Object.keys(RECORDS_LABEL) as Records[])
          .filter((id) => id !== 'modify_only' || current === id)
          .map((id) => {
            const needs = id === current ? undefined : recordsNeeds(row, id);
            return (
              <option key={id} value={id} disabled={!!needs}>
                {needs ? `${RECORDS_LABEL[id]} (${needs})` : RECORDS_LABEL[id]}
              </option>
            );
          })}
      </select>
    );
  };

  const fieldsButton = (screen: ScreenEntry) => {
    const row = rowOf(screen);
    if (!row) return <span className="text-text-muted">—</span>;
    const summary = fieldsSummary(grants, catalog, screen, row);
    return (
      <button
        type="button"
        className={link}
        aria-label={`Campos de ${row.label}: ${summary}`}
        aria-expanded={fieldsOf === row.resource}
        onClick={() => {
          const next = fieldsOf === row.resource ? undefined : row.resource;
          setFieldsOf(next);
          if (next) requestAnimationFrame(() => panelRef.current?.scrollIntoView?.({ block: 'nearest' }));
        }}
      >
        {summary}
      </button>
    );
  };

  const columns: DataTableColumn<ScreenEntry>[] = [
    {
      key: 'screen',
      header: 'Pantalla',
      minWidth: 112,
      rowHeader: true,
      cell: (screen) => (
        <span className="block whitespace-normal font-semibold text-text-main">{screen.label}</span>
      ),
    },
    { key: 'entry', header: 'Entrada y menú', width: 196, cell: entrySelect },
    ...DATA_ACTIONS.map(
      (action): DataTableColumn<ScreenEntry> => ({
        key: action,
        header: PERM_LABEL[action],
        width: action === 'delete' ? 84 : 64,
        headerClassName: '!px-0 !text-center !tracking-normal',
        cellClassName: '!px-0 !text-center',
        cell: (screen) => permBox(screen, action),
      }),
    ),
    { key: 'records', header: 'Registros', width: 208, cell: recordsSelect },
    { key: 'fields', header: 'Campos', width: 96, cell: fieldsButton },
  ];

  const open = screens.find((s) => s.object?.resource === fieldsOf);
  const openRow = open ? rowOf(open) : undefined;
  const panel = open && openRow ? (
    <div ref={panelRef}>
      <ObjectPanel
        key={openRow.resource}
        row={openRow}
        grants={grants}
        catalog={catalog}
        locked={locked}
        onLevel={(level) => chooseLevel(open, openRow, level)}
        onFields={(next, text) => {
          onChange(next);
          setNote(text);
        }}
        onClose={() => setFieldsOf(undefined)}
      />
    </div>
  ) : null;

  const card = (screen: ScreenEntry) => {
    const row = rowOf(screen);
    const isOpen = opened === screen.id;
    const entry = screen.tab ? entryOf(grants, screen.tab) : null;
    const reads = getsInto(grants, screen, reading);
    const line = [
      screen.readOf
        ? !reads ? 'Sin «Ver»' : inMenu(screen) ? 'En el menú' : 'Fuera del menú'
        : entry === null ? null : entry === 'no' ? 'No entra' : entry === 'menu' ? 'Entra' : 'Entra, fuera del menú',
      row && (!screen.readOf || reads) ? RECORDS_LABEL[recordsOf(row)] : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <div className="space-y-3">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setOpened(isOpen ? undefined : screen.id)}
          className="flex min-h-11 w-full items-center gap-3 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-text-main">{screen.label}</span>
            <span className="block text-sm text-text-muted">{line}</span>
          </span>
          <ChevronRight className={`size-4 shrink-0 text-text-muted ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
        </button>
        {isOpen ? (
          <div className="space-y-3">
            {screen.tab ? entrySelect(screen) : null}
            {row ? (
              <>
                <div className="grid grid-cols-4 gap-2">
                  {DATA_ACTIONS.map((action) => (
                    <span key={action} className="flex flex-col items-center text-xs text-text-muted">
                      {PERM_LABEL[action]}
                      {permBox(screen, action)}
                    </span>
                  ))}
                </div>
                {recordsSelect(screen)}
                <p className="text-sm text-text-muted">Campos: {fieldsButton(screen)}</p>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <SetupList
      id="pantallas-y-datos"
      title="Pantallas y datos"
      hint="Fuera del menú se llega igual, con un enlace o con el buscador. A las pantallas de datos entra quien tiene «Ver»."
      count={`${shown.length} de ${screens.length} pantallas`}
      filters={
        <>
          <SetupSearch id="ps-screen-find" label="Buscar una pantalla" placeholder="Buscar una pantalla" value={query} onChange={setQuery} />
          <SetupFilter id="ps-screen-show" label="Mostrar" value={show} onChange={(v) => setShow(v as Show)} options={SHOW_OPTIONS} />
        </>
      }
    >
      <DataTable
        rows={shown}
        columns={columns}
        rowKey={(screen) => screen.id}
        ariaLabel="Pantallas y datos"
        cardBreakpoint={720}
        renderMobileCard={card}
        emptyNode={<p className="p-6 text-center text-sm text-text-muted">Nada coincide con la búsqueda.</p>}
      />
      {panel}
      <p role="status" className={note ? 'border-t border-border-subtle px-4 py-3 text-sm text-text-muted sm:px-5' : 'sr-only'}>
        {note}
      </p>
    </SetupList>
  );
}
