'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, MoreHorizontal, Search, Trash2 } from 'lucide-react';
import type { PermissionSetDto } from '../../permissions/types';
import { setupBtn, setupBtnPrimary, setupInput } from '../ui/controls';
import {
  CellText,
  plainDescription,
  setupCol,
  setupStack,
  setupTable,
  setupTd,
  setupTdActions,
  setupTdName,
  setupTdNum,
  setupTh,
  setupThNum,
} from '../ui/table';
import { SETUP_APPS, appsOfGrants, type SetupApp } from './permissionSetMeta';
import { ManagedBadge, MANAGED_LABEL } from './ManagedBadge';
import { usePermissionSetUsage, type SetUsage } from './usePermissionSetUsage';

type PeopleFilter = '' | 'con' | 'sin';
type SortKey = 'n' | 'nz' | 'pm' | 'pl';

export interface PermissionSetListProps {
  sets: PermissionSetDto[];
  onOpen: (set: PermissionSetDto) => void;
  onClone: (set: PermissionSetDto) => void;
  onDelete: (set: PermissionSetDto) => void;
  onCreate: () => void;
}

function matches(set: PermissionSetDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    set.label.toLowerCase().includes(q) ||
    (set.description ?? '').toLowerCase().includes(q)
  );
}

const byName = (a: PermissionSetDto, b: PermissionSetDto) =>
  a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });

/** Search, filters, sort and a row menu over the sets; people come from the list response, groups from one request. */
export function PermissionSetList({ sets, onOpen, onClone, onDelete, onCreate }: PermissionSetListProps) {
  const [query, setQuery] = useState('');
  const [app, setApp] = useState<SetupApp | ''>('');
  const [people, setPeople] = useState<PeopleFilter>('');
  const [sort, setSort] = useState<SortKey>('n');
  const usage = usePermissionSetUsage(sets);

  const visible = useMemo(() => {
    const rows = sets.filter((s) => {
      if (!matches(s, query)) return false;
      if (app && !appsOfGrants(s.grants).includes(app)) return false;
      if (people) {
        const n = usage.get(s.key)?.people ?? null;
        if (n === null) return false;
        if (people === 'con' ? n === 0 : n > 0) return false;
      }
      return true;
    });
    const count = (s: PermissionSetDto) => usage.get(s.key)?.people ?? -1;
    return rows.sort((a, b) => {
      if (sort === 'nz') return byName(b, a);
      if (sort === 'pm') return count(b) - count(a) || byName(a, b);
      if (sort === 'pl') {
        // Sets whose count is unknown go last, as in «Más personas».
        const ca = count(a) < 0 ? Infinity : count(a);
        const cb = count(b) < 0 ? Infinity : count(b);
        return ca === cb ? byName(a, b) : ca - cb;
      }
      return byName(a, b);
    });
  }, [sets, query, app, people, sort, usage]);

  const filtering = Boolean(query.trim() || app || people);
  const clear = () => {
    setQuery('');
    setApp('');
    setPeople('');
  };

  if (sets.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
        <h2 className="text-sm font-semibold text-text-main">Todavía no hay conjuntos</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-text-muted">
          Un conjunto agrupa lo que una persona puede ver y hacer. Creá el primero.
        </p>
        <button type="button" onClick={onCreate} className={`${setupBtnPrimary} mt-4`}>
          Nuevo conjunto
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label="Lista de conjuntos"
      className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4 shadow-card"
    >
      <div role="search" aria-label="Buscar y filtrar conjuntos" className="flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="ps-list-find" className="mb-1 block text-sm font-semibold text-text-main">
            Buscar
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
            />
            <input
              id="ps-list-find"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Nombre o descripción"
              autoComplete="off"
              className={`${setupInput} pl-9`}
            />
          </div>
        </div>
        <FilterSelect id="ps-list-app" label="App" value={app} onChange={(v) => setApp(v as SetupApp | '')}>
          <option value="">Todas</option>
          {SETUP_APPS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="ps-list-people"
          label="Personas"
          value={people}
          onChange={(v) => setPeople(v as PeopleFilter)}
        >
          <option value="">Todos</option>
          <option value="con">Con personas</option>
          <option value="sin">Sin personas</option>
        </FilterSelect>
        <FilterSelect id="ps-list-sort" label="Ordenar por" value={sort} onChange={(v) => setSort(v as SortKey)}>
          <option value="n">Nombre (A–Z)</option>
          <option value="nz">Nombre (Z–A)</option>
          <option value="pm">Más personas</option>
          <option value="pl">Menos personas</option>
        </FilterSelect>
      </div>

      <div className="flex items-center justify-between gap-3">
        <p role="status" aria-live="polite" className="text-sm text-text-muted">
          {visible.length} de {sets.length} conjuntos
        </p>
        {filtering ? (
          <button type="button" onClick={clear} className="text-sm font-semibold text-primary underline">
            Limpiar filtros
          </button>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-subtle px-6 py-8 text-center">
          <b className="text-sm text-text-main">No hay conjuntos con ese filtro</b>
          <span className="text-sm text-text-muted">Probá con otra palabra o sacá algún filtro.</span>
          <button type="button" onClick={clear} className={`${setupBtn} mt-2`}>
            Limpiar filtros
          </button>
        </div>
      ) : (
        <div className={setupStack.wrap}>
          <table className={`${setupTable} ${setupStack.table} md:min-w-[52rem]`}>
            <caption className="sr-only">Conjuntos de permisos</caption>
            <colgroup className={setupStack.wide}>
              <col />
              <col className={setupCol.desc} />
              <col className={setupCol.apps} />
              <col className={setupCol.number} />
              <col className={setupCol.groups} />
              <col className={setupCol.menu} />
            </colgroup>
            <thead className={setupStack.wide}>
              <tr className="border-b border-border-subtle">
                <th scope="col" className={setupTh}>Nombre</th>
                <th scope="col" className={setupTh}>Para qué sirve</th>
                <th scope="col" className={setupTh}>Apps</th>
                <th scope="col" className={setupThNum}>Personas</th>
                <th scope="col" className={setupTh}>Grupos</th>
                <th scope="col" className={setupTh}>
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody className={setupStack.body}>
              {visible.map((set) => (
                <Row
                  key={set.id}
                  set={set}
                  usage={usage.get(set.key)}
                  onOpen={onOpen}
                  onClone={onClone}
                  onDelete={onDelete}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FilterSelect({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold text-text-main">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={setupInput}>
        {children}
      </select>
    </div>
  );
}

function Row({
  set,
  usage,
  onOpen,
  onClone,
  onDelete,
}: {
  set: PermissionSetDto;
  usage: SetUsage | undefined;
  onOpen: (set: PermissionSetDto) => void;
  onClone: (set: PermissionSetDto) => void;
  onDelete: (set: PermissionSetDto) => void;
}) {
  const apps = appsOfGrants(set.grants);
  const description = plainDescription(set.description);
  const groups = usage?.groups.length ? usage.groups.join(', ') : '';
  return (
    <tr className={`border-b border-border-subtle last:border-b-0 ${setupStack.row}`}>
      <th scope="row" className={`${setupTdName} ${setupStack.cell} max-md:flex-col`}>
        <button
          type="button"
          onClick={() => onOpen(set)}
          title={set.label}
          className="block max-w-full text-left text-primary hover:underline"
        >
          <span className="line-clamp-2 break-words">{set.label}</span>
        </button>
        {set.managedByRepo ? (
          <span className="mt-1 block">
            <ManagedBadge />
          </span>
        ) : null}
      </th>
      <td className={`${setupTd} ${setupStack.cell}`}>{description ? <CellText text={description} lines={2} /> : '—'}</td>
      <td data-label="Apps:" className={`${setupTd} ${setupStack.cell}`}>{apps.length ? <CellText text={apps.join(', ')} lines={2} /> : '—'}</td>
      <td data-label="Personas:" className={`${setupTdNum} ${setupStack.cell}`}>{usage?.people ?? '—'}</td>
      <td data-label="Grupos:" className={`${setupTd} ${setupStack.cell}`}>{groups ? <CellText text={groups} lines={2} /> : '—'}</td>
      <td className={`${setupTdActions} ${setupStack.action}`}>
        <RowMenu set={set} onOpen={onOpen} onClone={onClone} onDelete={onDelete} />
      </td>
    </tr>
  );
}

function RowMenu({
  set,
  onOpen,
  onClone,
  onDelete,
}: {
  set: PermissionSetDto;
  onOpen: (set: PermissionSetDto) => void;
  onClone: (set: PermissionSetDto) => void;
  onDelete: (set: PermissionSetDto) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const item =
    'flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-text-main hover:bg-surface-alt focus-visible:bg-surface-alt focus-visible:outline-none';
  const pick = (fn: (s: PermissionSetDto) => void) => () => {
    setOpen(false);
    fn(set);
  };

  return (
    <div ref={root} className="relative inline-block text-left">
      <button
        type="button"
        aria-label={`Acciones de «${set.label}»`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${setupBtn} px-2`}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Acciones del conjunto"
          className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-lg border border-border-subtle bg-surface py-1 shadow-modal"
        >
          <button type="button" role="menuitem" onClick={pick(onOpen)} className={item}>
            <ExternalLink aria-hidden="true" className="size-4" />
            Abrir
          </button>
          <button type="button" role="menuitem" onClick={pick(onClone)} className={item}>
            <Copy aria-hidden="true" className="size-4" />
            Clonar
          </button>
          <hr className="my-1 border-border-subtle" />
          <button
            type="button"
            role="menuitem"
            onClick={pick(onDelete)}
            disabled={set.managedByRepo === true}
            title={set.managedByRepo ? MANAGED_LABEL : undefined}
            className={`${item} text-status-danger disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <Trash2 aria-hidden="true" className="size-4" />
            Eliminar
          </button>
        </div>
      ) : null}
    </div>
  );
}
