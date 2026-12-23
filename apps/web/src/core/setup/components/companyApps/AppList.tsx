'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import type { AdminAppDto, OfferedProductDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { useUrlParams, useUrlSort, writeUrl } from '../../useUrlState';
import { SetupFilter, SetupList, SetupPageHeader, SetupRowCard, SetupRowMenu, SetupSearch, setupRowLink } from '../ui';
import { seg } from './client';
import { AppsLoadState } from './LoadState';
import { CompanyAppMark, ContractBadge, DragHandle, HiddenBadge } from './marks';
import { RenameModal } from './RenameModal';
import { useNavigationAdmin } from './useNavigationAdmin';
import { useRowOrder } from './useRowOrder';

export const COMPANY_APPS_HREF = '/setup/administracion/navegacion';

const STATES = [
  { value: 'all', label: 'Todas' },
  { value: 'yes', label: 'Contratadas' },
  { value: 'no', label: 'No contratadas' },
];

/** The words of `?estado=`. */
const STATE_WORDS: Record<string, string> = { contratadas: 'yes', 'no-contratadas': 'no' };
const SORT_WORDS = { app: 'app' } as const;

const ASK = 'Consultanos para sumarla';

/** An app of the company, or a product it does not have: that one can only be read (T24). */
type Row = AdminAppDto | OfferedProductDto;
const isProduct = (row: Row): row is OfferedProductDto => !('tabs' in row);

const screens = (count: number) => `${count} ${count === 1 ? 'pantalla' : 'pantallas'}`;

export function AppList() {
  const { query, change, busy } = useNavigationAdmin();
  const params = useUrlParams();
  const search = params.get('q') ?? '';
  const state = STATE_WORDS[params.get('estado') ?? ''] ?? 'all';
  const setSearch = (q: string) => writeUrl({ q });
  const setState = (next: string) =>
    writeUrl({ estado: Object.keys(STATE_WORDS).find((word) => STATE_WORDS[word] === next) ?? null });
  const [sort, setSort] = useUrlSort(SORT_WORDS);
  const [renaming, setRenaming] = useState<AdminAppDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apps = query.data?.apps ?? [];
  const term = search.trim().toLocaleLowerCase('es');
  const products = query.data?.products ?? [];
  const matching = <T extends Row>(rows: T[]): T[] => {
    const found = rows.filter(
      (row) =>
        row.label.toLocaleLowerCase('es').includes(term) && (state === 'all' || row.licensed === (state === 'yes')),
    );
    if (sort) found.sort((a, b) => a.label.localeCompare(b.label, 'es') * (sort.direction === 'asc' ? 1 : -1));
    return found;
  };
  // Products always go after the apps, however the list is sorted.
  const shown: Row[] = [...matching(apps), ...matching(products)];

  const apply = async (...args: Parameters<typeof change>) => {
    setError(null);
    const refused = await change(...args);
    setError(refused);
    return !refused;
  };
  const { containerRef, rowProps, menu: orderItems } = useRowOrder({
    slugs: apps.map((app) => app.slug),
    busy,
    locked: Boolean(term || sort || state !== 'all'),
    reorder: (slugs, slug) =>
      apply(
        { method: 'PUT', path: '/apps/order', body: { slugs } },
        `Moviste la app «${apps.find((app) => app.slug === slug)?.label}».`,
      ),
  });

  const name = (app: AdminAppDto) => (
    <span className="flex min-w-0 items-center gap-2">
      <Link href={`${COMPANY_APPS_HREF}?app=${seg(app.slug)}`} draggable={false} className={setupRowLink}>
        {app.label}
      </Link>
      {app.isActive ? null : <HiddenBadge />}
    </span>
  );
  const menu = (app: AdminAppDto) => (
    <SetupRowMenu
      label={app.label}
      items={orderItems(app.slug, {
        rename: () => setRenaming(app),
        show: app.isActive
          ? undefined
          : () =>
              void apply(
                { method: 'PATCH', path: `/apps/${seg(app.slug)}`, body: { isActive: true } },
                `Mostraste la app «${app.label}».`,
              ),
      })}
    />
  );
  const product = (row: OfferedProductDto) => (
    <span className="min-w-0">
      <span className="block font-semibold text-text-main">{row.label}</span>
      <span className="block max-w-[56ch] whitespace-normal text-sm text-text-muted">{row.description}</span>
      <span className="block whitespace-normal text-sm text-text-muted">{ASK}</span>
    </span>
  );
  const columns: DataTableColumn<Row>[] = [
    {
      key: 'app',
      header: 'App',
      sortable: true,
      minWidth: 220,
      rowHeader: true,
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-3">
          {/* Keeps the marks in one column; a product cannot be moved. */}
          {isProduct(row) ? <span aria-hidden="true" className="size-4 shrink-0" /> : <DragHandle />}
          <CompanyAppMark slug={row.slug} label={row.label} />
          {isProduct(row) ? product(row) : name(row)}
        </span>
      ),
    },
    { key: 'screens', header: 'Pantallas', minWidth: 120, cell: (row) => (isProduct(row) ? '—' : row.tabs.length || '—') },
    { key: 'state', header: 'Estado', minWidth: 150, cell: (app) => <ContractBadge licensed={app.licensed} /> },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 80,
      align: 'right',
      cell: (row) => (isProduct(row) ? null : menu(row)),
    },
  ];

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Empresa' }, { label: 'Apps de la empresa' }]}
        title="Apps de la empresa"
        description="Qué tenés contratado y cómo se ve en el menú de arriba."
      />
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
      {!query.data ? (
        <AppsLoadState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <div ref={containerRef}>
          <SetupList
            label="Apps"
            count={`${shown.length} de ${apps.length + products.length} apps`}
            filters={
              <>
                <SetupSearch id="company-apps-search" placeholder="Buscar una app" value={search} onChange={setSearch} />
                <SetupFilter id="company-apps-state" label="Estado" value={state} options={STATES} onChange={setState} />
              </>
            }
          >
            <DataTable
              ariaLabel="Apps de la empresa"
              rows={shown}
              columns={columns}
              rowKey={(app) => app.slug}
              rowProps={(row) => (isProduct(row) ? { 'data-row': row.slug } : rowProps(row.slug))}
              sort={sort}
              onSortChange={setSort}
              emptyTitle="Ninguna app coincide"
              renderMobileCard={(app) => isProduct(app) ? (
                <SetupRowCard
                  leading={<CompanyAppMark slug={app.slug} label={app.label} />}
                  title={app.label}
                  lines={[app.description, ASK]}
                  aside={<ContractBadge licensed={false} />}
                />
              ) : (
                <SetupRowCard
                  leading={<CompanyAppMark slug={app.slug} label={app.label} />}
                  title={
                    <Link
                      href={`${COMPANY_APPS_HREF}?app=${seg(app.slug)}`}
                      className={`${setupRowLink} !whitespace-normal`}
                    >
                      {app.label}
                    </Link>
                  }
                  lines={[
                    app.isActive ? null : <HiddenBadge />,
                    screens(app.tabs.length),
                    app.licensed ? null : ASK,
                  ]}
                  aside={
                    <div className="flex items-center gap-2">
                      <ContractBadge licensed={app.licensed} />
                      {menu(app)}
                    </div>
                  }
                />
              )}
            />
          </SetupList>
        </div>
      )}
      {renaming ? (
        <RenameModal
          current={renaming.label}
          onClose={() => setRenaming(null)}
          onSave={(label) =>
            change(
              { method: 'PATCH', path: `/apps/${seg(renaming.slug)}`, body: { label } },
              `Renombraste la app «${renaming.label}» a «${label}».`,
            )
          }
        />
      ) : null}
    </div>
  );
}
