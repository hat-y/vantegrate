'use client';

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useClientBrand } from '@/core/auth/clientBrand';
import { readSetupVisits } from '@/core/tabs/setupRecents';
import { CURRENCY_QUERY_KEY, fetchDefaultCurrency } from '../../currency/client';
import { companyLogoSrc } from '../../company/client';
import { loadUserAccess, USER_ACCESS_QUERY_KEY } from '../../users/access';
import { LoadFailure } from '../ui/LoadFailure';
import { SetupBoxRow, SetupPageHeader, SetupPanel } from '../ui';
import { AppStatesBox, ReviewBox } from './boxes';
import {
  HREF,
  accessOf,
  useAppStates,
  useCompany,
  useReview,
  useUsers,
  type Access,
  type HomeProps,
} from './data';
import { HomeBox, HomeFailure, HomeNote, HomeRow, HomeRows, HomeSkeleton } from './HomeBox';
import { AreaIcon, CompanyMark } from './icons';
import { useSource } from './source';

const NOT_LOADED = 'Sin cargar';
const CURRENCY_NAMES: Record<string, string> = { ARS: 'Pesos', USD: 'Dólares' };

function CompanyPanel({ access, company }: { access: Access; company: ReturnType<typeof useCompany> }) {
  const currency = useSource(CURRENCY_QUERY_KEY, fetchDefaultCurrency);
  if (company.state === 'denied') return null;
  if (company.state === 'failed') {
    return <LoadFailure message="No pudimos cargar los datos de la empresa." busy={company.busy} onRetry={company.retry} />;
  }
  if (!company.data) {
    return (
      <div aria-busy="true" className="min-h-96 animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-56">
        <span className="sr-only">Cargando…</span>
      </div>
    );
  }
  const data = company.data;
  const code = currency.data?.currency;
  const money = code ? (CURRENCY_NAMES[code] ?? code) : currency.state === 'failed' ? 'Moneda sin datos' : null;
  const city = data.timezone.split('/').at(-1)?.replaceAll('_', ' ');
  const fields: [string, string][] = [
    ['Razón social', data.legalName || NOT_LOADED],
    ['CUIT', data.taxId || NOT_LOADED],
    ['Contacto', data.supportEmail || NOT_LOADED],
    ['Moneda y hora', [money, city].filter(Boolean).join(' · ')],
  ];
  return (
    <SetupPanel
      id="company"
      title={data.displayName}
      subtitle={data.website || 'Sitio web sin cargar'}
      icon={
        <CompanyMark
          logoUrl={companyLogoSrc(data)}
          name={data.displayName}
          className="size-12 text-2xl text-primary"
        />
      }
      action={
        access.pages.has(HREF.company) ? (
          <Link
            href={HREF.company}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-panel-accent px-5 text-sm font-semibold text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-panel-fg sm:w-auto"
          >
            Editar datos
          </Link>
        ) : null
      }
    >
      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-panel-line pt-5 @[720px]/workspace:grid-cols-4">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-sm text-panel-muted">{label}</dt>
            <dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </SetupPanel>
  );
}

const TIME = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const DATE = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short' });

function visitedAt(at: number): string {
  const day = (ms: number) => new Date(ms).toDateString();
  if (day(at) === day(Date.now())) return `Hoy, ${TIME.format(at)}`;
  if (day(at) === day(Date.now() - 86_400_000)) return `Ayer, ${TIME.format(at)}`;
  return DATE.format(at);
}

const never = () => () => undefined;

function RecentBox({ access }: { access: Access }) {
  // The store is this browser's: nothing of it exists while rendering on the server.
  const onClient = useSyncExternalStore(never, () => true, () => false);
  const recent = (onClient ? readSetupVisits() : [])
    .flatMap((visit) => {
      const page = access.pages.get(visit.href);
      return page ? [{ ...visit, ...page }] : [];
    })
    .slice(0, 3);
  return (
    <HomeBox id="recent" title="Entraste hace poco">
      {!onClient ? (
        <HomeSkeleton />
      ) : recent.length === 0 ? (
        <HomeNote>Todavía no entraste a ninguna página.</HomeNote>
      ) : (
        <HomeRows>
          {recent.map((visit) => (
            <HomeRow
              key={visit.href}
              href={visit.href}
              lead={
                <span className="grid size-8 place-items-center rounded-lg bg-primary-soft">
                  <AreaIcon area={visit.areaId} />
                </span>
              }
              title={visit.item.LABEL}
              detail={visit.area}
              aside={visitedAt(visit.at)}
            />
          ))}
        </HomeRows>
      )}
    </HomeBox>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('');

function PeopleBox({ access }: { access: Access }) {
  const users = useUsers();
  // What each one holds says more than the address; without it the row shows the address.
  const held = useSource(USER_ACCESS_QUERY_KEY, loadUserAccess);
  const holds = (id: string) => {
    const mine = held.data?.byUser[id];
    return mine ? [...mine.sets, ...mine.groups].map((entry) => entry.label).join(', ') : '';
  };
  if (users.state === 'denied') return null;
  const all = users.data ?? [];
  return (
    <HomeBox
      id="people"
      title="Personas"
      link={
        users.data && access.pages.has(HREF.users)
          ? { href: HREF.users, label: all.length === 1 ? 'Ver la persona' : `Ver las ${all.length}` }
          : undefined
      }
    >
      {users.state === 'loading' ? (
        <HomeSkeleton />
      ) : users.state === 'failed' ? (
        <HomeFailure message="No pudimos cargar las personas." busy={users.busy} onRetry={users.retry} />
      ) : (
        <HomeRows>
          {all
            .filter((user) => user.isActive)
            .slice(0, 3)
            .map((user) => (
              <HomeRow
                key={user.id}
                lead={
                  <span className="grid size-8 place-items-center rounded-full bg-primary-soft text-xs font-semibold text-primary">
                    {initials(user.displayName)}
                  </span>
                }
                title={user.displayName}
                detail={holds(user.id) || user.email}
              />
            ))}
        </HomeRows>
      )}
    </HomeBox>
  );
}

/** «Resumen de <empresa>»: the company, what is waiting, what was visited, its people and apps. */
export function CompanySummary(props: HomeProps) {
  const access = accessOf(props);
  const company = useCompany();
  const review = useReview(access, 'company');
  const states = useAppStates(access);
  const brand = useClientBrand();
  const name = company.data?.displayName ?? brand?.name;
  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Resumen' }]}
        title={name ? `Resumen de ${name}` : 'Resumen de la empresa'}
      />
      <CompanyPanel access={access} company={company} />
      <SetupBoxRow>
        <ReviewBox review={review} />
        <RecentBox access={access} />
      </SetupBoxRow>
      <SetupBoxRow>
        <PeopleBox access={access} />
        <AppStatesBox states={states} title="Aplicaciones" link />
      </SetupBoxRow>
    </div>
  );
}
