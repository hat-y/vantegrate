'use client';

import React, { useState } from 'react';
import type { AdminTabDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { SetupColumns, SetupList, SetupPageHeader, SetupRowCard, SetupRowMenu } from '../ui';
import { COMPANY_APPS_HREF } from './AppList';
import { seg } from './client';
import { AppsLoadState } from './LoadState';
import { ContractBadge, DragHandle, HiddenBadge } from './marks';
import { MenuPreview } from './MenuPreview';
import { RenameModal } from './RenameModal';
import { useNavigationAdmin } from './useNavigationAdmin';
import { useRowOrder } from './useRowOrder';

/** The page of one app: order and names of its screens, for the whole company. */
export function AppPage({ slug }: { slug: string }) {
  const { query, change, busy } = useNavigationAdmin();
  const [renaming, setRenaming] = useState<AdminTabDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const app = query.data?.apps.find((item) => item.slug === slug);
  const tabs = app?.tabs ?? [];
  const path = `/apps/${seg(slug)}/tabs`;

  const apply = async (...args: Parameters<typeof change>) => {
    setError(null);
    const refused = await change(...args);
    setError(refused);
    return !refused;
  };
  const { containerRef, rowProps, menu: orderItems } = useRowOrder({
    slugs: tabs.map((tab) => tab.slug),
    busy,
    reorder: (slugs, moved) =>
      apply(
        { method: 'PUT', path: `${path}/order`, body: { slugs } },
        `Moviste la pantalla «${tabs.find((tab) => tab.slug === moved)?.label}».`,
      ),
  });

  const name = (tab: AdminTabDto) => (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate font-semibold text-text-main">{tab.label}</span>
      {tab.isActive ? null : <HiddenBadge />}
      {tab.licensed ? null : <ContractBadge licensed={false} />}
    </span>
  );
  const menu = (tab: AdminTabDto) => (
    <SetupRowMenu
      label={tab.label}
      items={orderItems(tab.slug, {
        rename: () => setRenaming(tab),
        show: tab.isActive
          ? undefined
          : () =>
              void apply(
                { method: 'PATCH', path: `${path}/${seg(tab.slug)}`, body: { isActive: true } },
                `Mostraste la pantalla «${tab.label}».`,
              ),
      })}
    />
  );
  const columns: DataTableColumn<AdminTabDto>[] = [
    {
      key: 'screen',
      header: 'Pantalla',
      minWidth: 220,
      rowHeader: true,
      cell: (tab) => (
        <span className="flex min-w-0 items-center gap-3">
          <DragHandle />
          {name(tab)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 80,
      align: 'right',
      cell: menu,
    },
  ];

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Apps de la empresa', href: COMPANY_APPS_HREF },
          { label: app?.label ?? 'App' },
        ]}
        title={app?.label ?? 'App'}
        badge={app && !app.isActive ? <HiddenBadge /> : undefined}
        description="El orden y los nombres valen para toda la empresa."
      />
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
      {!query.data ? (
        <AppsLoadState error={query.error} onRetry={() => void query.refetch()} />
      ) : !app ? (
        <p role="alert" className="text-sm text-text-main">
          Esa app ya no existe.
        </p>
      ) : (
        <SetupColumns aside={<MenuPreview app={app} />}>
          <div ref={containerRef}>
            <SetupList
              id="company-app-screens"
              title="Pantallas"
              hint="Para cambiar el orden, arrastralas o usá «···»."
              count={`${tabs.length} de ${tabs.length} pantallas`}
            >
              <DataTable
                ariaLabel={`Pantallas de ${app.label}`}
                rows={tabs}
                columns={columns}
                rowKey={(tab) => tab.slug}
                rowProps={(tab) => rowProps(tab.slug)}
                cardBreakpoint={480}
                emptyTitle="Esta app todavía no tiene pantallas"
                renderMobileCard={(tab) => (
                  <SetupRowCard
                    title={<span className="min-w-0 [overflow-wrap:anywhere]">{tab.label}</span>}
                    lines={[
                      tab.isActive ? null : <HiddenBadge />,
                      tab.licensed ? null : <ContractBadge licensed={false} />,
                    ]}
                    aside={menu(tab)}
                  />
                )}
              />
            </SetupList>
          </div>
        </SetupColumns>
      )}
      {renaming ? (
        <RenameModal
          current={renaming.label}
          onClose={() => setRenaming(null)}
          onSave={(label) =>
            change(
              { method: 'PATCH', path: `${path}/${seg(renaming.slug)}`, body: { label } },
              `Renombraste la pantalla «${renaming.label}» a «${label}».`,
            )
          }
        />
      ) : null}
    </div>
  );
}
