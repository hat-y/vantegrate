'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronRight, FileText, Gauge, MessagesSquare, Power, Sparkles } from 'lucide-react';
import { BarList } from '@/core/components/ui/BarList';
import { DailyChart } from '@/core/components/ui/DailyChart';
import { useUsers } from '@/core/setup/components/home/data';
import { monthDays, outOfHundred } from '@/core/setup/components/home/figures';
import { HomeFailure, HomeSkeleton } from '@/core/setup/components/home/HomeBox';
import { useSource, type Source } from '@/core/setup/components/home/source';
import {
  PersonLink,
  SetupPageHeader,
  SetupPanel,
  SetupPanelStat,
  SetupPanelStats,
  SetupSection,
  setupPanelBtn,
} from '@/core/setup/components/ui';
import { VantiosLogo } from '../VantiosLogo';
import {
  MODELS_KEY,
  MODELS_SETTINGS_KEY,
  PROFILE_KEY,
  SETTINGS_KEY,
  USAGE_KEY,
  monthConversationsQuery,
  vantiosAdmin,
} from './adminClient';
import { buenosAiresDay, formatCount } from './conversationsFormat';
import { formatUsd } from './money';
import { monthName, sharePercent } from './usageMath';

const BASE = '/setup/administracion';

/** A figure of the panel; `value` is read only once its sources answered. */
function Figure({
  label,
  sources,
  value,
  hint,
  bar,
}: {
  label: string;
  sources: Source<unknown>[];
  value?: string;
  hint?: string;
  bar?: number;
}) {
  const failed = sources.filter((s) => s.state === 'failed');
  const loading = failed.length === 0 && sources.some((s) => s.state === 'loading');
  return (
    <SetupPanelStat
      label={label}
      value={failed.length > 0 ? '—' : loading ? '…' : value}
      hint={loading ? 'Cargando…' : failed.length > 0 ? 'No pudimos cargarlo.' : hint}
    >
      {failed.length > 0 ? (
        <button type="button" className={`${setupPanelBtn} self-start`} onClick={() => failed.forEach((s) => s.retry())}>
          Reintentar
        </button>
      ) : bar !== undefined ? (
        <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-panel-line">
          <span className="block h-full rounded-full bg-panel-accent" style={{ width: `${bar}%` }} />
        </span>
      ) : null}
    </SetupPanelStat>
  );
}

/** Setup → VantiOS → Resumen: is it used and does it answer well. What it costs belongs to Consumo y topes. */
export function VantiosSummaryPage() {
  const from = `${buenosAiresDay(new Date()).slice(0, 8)}01`;
  const settings = useSource(SETTINGS_KEY, vantiosAdmin.getSettings);
  const usage = useSource(USAGE_KEY, vantiosAdmin.getUsage);
  const people = useUsers();
  const monthQuery = monthConversationsQuery(from);
  const conversations = useSource(monthQuery.queryKey, monthQuery.queryFn);
  const modelSettings = useSource(MODELS_SETTINGS_KEY, vantiosAdmin.getModelsSettings);
  const models = useSource(MODELS_KEY, vantiosAdmin.getModels, modelSettings.state === 'ok');
  const profile = useSource(PROFILE_KEY, vantiosAdmin.getProfile);

  const users = usage.data?.users.filter((u) => u.tokens > 0 || u.costMicroUsd > 0) ?? [];
  const usedIds = new Set(users.map((u) => u.userId));
  const active = people.data?.filter((p) => p.isActive);
  const missing = active?.filter((p) => !usedIds.has(p.id)) ?? [];
  const using = active ? active.length - missing.length : users.length;
  const month = usage.data ? monthName(usage.data.monthStart) : undefined;
  const byDay = conversations.data?.month;
  const state = settings.data ? (settings.data.enabled ? 'Encendido' : 'Apagado') : undefined;
  const total = usage.data?.monthToDateMicroUsd ?? 0;

  const totals = conversations.data?.totals;
  const count = (value: number | undefined) => (value === undefined ? undefined : formatCount(value));
  const ofAll = (value: number | undefined) =>
    value === undefined || !totals?.conversations ? undefined : outOfHundred(value, totals.conversations);
  const perDay = totals ? Math.round(totals.conversations / Number(buenosAiresDay(new Date()).slice(8, 10))) : 0;
  const startedHint = !totals
    ? undefined
    : perDay > 0
      ? `Empezadas este mes, unas ${formatCount(perDay)} por día`
      : 'Empezadas este mes';
  // A month without conversations has no figure about them.
  const none = totals?.conversations === 0;

  const model = modelSettings.data?.standardModel;
  const published = profile.data?.published?.version;
  const rows = [
    { href: `${BASE}/vantios`, label: 'General', icon: Power, source: settings, value: state },
    {
      href: `${BASE}/vantios-modelo`,
      label: 'Modelo de IA',
      icon: Sparkles,
      source: modelSettings,
      value: models.data?.models.find((m) => m.id === model)?.name,
    },
    {
      href: `${BASE}/vantios-consumo`,
      label: 'Consumo y topes',
      icon: Gauge,
      source: settings,
      value: settings.data ? `${formatUsd(settings.data.monthlyBudgetCents)} por mes` : undefined,
    },
    {
      href: `${BASE}/vantios-instrucciones`,
      label: 'Instrucciones',
      icon: FileText,
      source: profile,
      value: profile.data ? (published ? `Versión ${published}` : 'Sin publicar') : undefined,
    },
    {
      href: `${BASE}/vantios-conversaciones`,
      label: 'Conversaciones',
      icon: MessagesSquare,
      source: conversations,
      value: undefined,
    },
  ].filter((row) => row.source.state !== 'denied');
  const failedRows = rows.filter((row) => row.source.state === 'failed');

  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'VantiOS' }, { label: 'Resumen' }]}
        title="Resumen de VantiOS"
      />
      <SetupPanel
        id="vantios"
        title="VantiOS"
        subtitle={month ? `Uso · ${month}` : 'Uso del mes'}
        icon={<VantiosLogo size={36} />}
        status={state}
      >
        <div className="[&>div]:min-h-32">
          <SetupPanelStats>
            {usage.state !== 'denied' ? (
              <Figure
                label="Personas que lo usan"
                sources={[usage, ...(people.state === 'denied' ? [] : [people])]}
                value={active ? `${using} de ${active.length}` : formatCount(using)}
                bar={active?.length ? sharePercent(using, active.length) : undefined}
                hint={
                  missing.length === 1
                    ? `Falta ${missing[0].displayName}`
                    : missing.length > 1
                      ? `Faltan ${missing.length} personas`
                      : undefined
                }
              />
            ) : null}
            {conversations.state !== 'denied' && !none ? (
              <>
                <Figure
                  label="Conversaciones este mes"
                  sources={[conversations]}
                  value={count(totals?.conversations)}
                  hint={startedHint}
                />
                <Figure
                  label="Marcadas como malas"
                  sources={[conversations]}
                  value={count(totals?.markedDown)}
                  hint={ofAll(totals?.markedDown)}
                />
                <Figure
                  label="Con error"
                  sources={[conversations]}
                  value={count(totals?.withErrors)}
                  hint={ofAll(totals?.withErrors)}
                />
              </>
            ) : null}
          </SetupPanelStats>
        </div>
        {conversations.state === 'loading' ? (
          <div key="loading" aria-busy="true" className="mt-5 min-h-[23rem] animate-pulse rounded-lg bg-panel-line">
            <span className="sr-only">Cargando…</span>
          </div>
        ) : byDay ? (
          <div key="chart" className="mt-5 space-y-3 border-t border-panel-line pt-5">
            <h3 className="text-base font-semibold">Conversaciones por día</h3>
            <DailyChart
              tone="panel"
              whole
              days={monthDays(byDay, byDay.byDay)}
              today={Number(byDay.today.slice(8, 10))}
              title={`Conversaciones por día de ${monthName(byDay.monthStart)}: ${formatCount(byDay.conversations)} en el mes`}
              caption="Conversaciones por día"
              valueHeader="Conversaciones"
              formatValue={formatCount}
              formatDay={String}
            />
            <p className="max-w-[55ch] text-sm text-panel-muted">
              Cada día cuenta las conversaciones en las que alguien escribió, aunque hayan empezado antes.
            </p>
          </div>
        ) : none ? (
          <p className="mt-5 border-t border-panel-line pt-5 text-sm">Todavía no hay conversaciones este mes.</p>
        ) : null}
      </SetupPanel>

      {usage.state !== 'denied' ? (
        <SetupSection id="quien" title="Quién lo usa más" hint="Según lo que gastó cada una este mes.">
          {usage.state === 'failed' ? (
            <HomeFailure message="No pudimos cargar quién lo usa." busy={usage.busy} onRetry={usage.retry} />
          ) : !usage.data ? (
            <HomeSkeleton />
          ) : users.length === 0 ? (
            <p className="text-sm text-text-muted">Nadie usó VantiOS este mes.</p>
          ) : (
            <BarList
              layout="above"
              label="Parte del uso por persona"
              max={total}
              bars={users.slice(0, 3).map((u) => ({
                key: u.userId,
                label: <PersonLink id={u.userId} name={u.name} />,
                value: u.costMicroUsd,
                amount: `${sharePercent(u.costMicroUsd, total)} %`,
              }))}
            />
          )}
        </SetupSection>
      ) : null}

      <SetupSection id="ajustes" title="Ajustes de VantiOS">
        <ul aria-label="Ajustes de VantiOS" className="divide-y divide-border-subtle">
          {rows.map(({ href, label, icon: Icon, source, value }) => (
            <li key={href}>
              <Link
                href={href}
                className="flex min-h-14 items-center gap-3 rounded-lg py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
                  <Icon size={16} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 text-text-main">{label}</span>
                <span className="min-w-0 text-right text-text-muted [overflow-wrap:anywhere]">
                  {source.state === 'loading' ? '…' : value}
                </span>
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
              </Link>
            </li>
          ))}
        </ul>
        {failedRows.length > 0 ? (
          <HomeFailure
            message="Algunos valores no se pudieron cargar."
            busy={failedRows.some((row) => row.source.busy)}
            onRetry={() => failedRows.forEach((row) => row.source.retry())}
          />
        ) : null}
      </SetupSection>
    </div>
  );
}
