'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type {
  AiUsageDto,
  AiUsageOfAppDto,
  VantiosConversationCostDto,
  VantiosModelDto,
} from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { AppMark } from '@/core/setup/components/home/icons';
import { SetupPageHeader, SetupPanelStat, SetupSection, setupBtn } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import {
  AdminApiError,
  MODELS_KEY,
  SETTINGS_KEY,
  USAGE_KEY,
  vantiosAdmin,
} from './adminClient';
import {
  AI_APP_LICENCES,
  AI_APP_NAMES,
  AI_APP_PAGES,
  COMPANY_USAGE_PAGE,
  aiUsage,
  aiUsageKey,
  allUnknown,
  capState,
  costText,
  kindText,
  unknownUses,
  type AiApp,
} from './aiUsage';
import { AiSpendPanel } from './AiSpendPanel';
import { formatCount } from './conversationsFormat';
import { formatUsd } from './money';
import { PeopleCard, TierCard } from './usageBreakdown';
import { CapBox, CapModal, CapNotice, type CapContext } from './usageLimits';
import { microToCents, sharePercent } from './usageMath';

const usd = (micro: number) => formatUsd(microToCents(micro));

/** Header, and the loading, forbidden and error states of a spend page. */
function SpendFrame({
  crumb,
  title,
  description,
  query,
  children,
}: {
  crumb: string;
  title: string;
  description: string;
  query: UseQueryResult<AiUsageDto>;
  children: (data: AiUsageDto) => React.ReactNode;
}) {
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: crumb }, { label: title }]}
        title={title}
        description={description}
      />
      {query.data ? (
        children(query.data)
      ) : forbidden ? (
        <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para ver el consumo.
        </p>
      ) : query.isError ? (
        <LoadFailure message="No se pudo cargar el consumo del mes." onRetry={() => void query.refetch()} />
      ) : (
        // As tall as the screen: nothing below moves in view when the figures arrive.
        <div aria-busy="true" className="min-h-dvh rounded-xl bg-surface-alt p-5">
          <p className="text-sm text-text-muted">Cargando consumo…</p>
        </div>
      )}
    </div>
  );
}

/** What VantiOS needs to name the model used past the general cap. */
function useLightModel(hasVantios: boolean, canChooseModels: boolean) {
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: vantiosAdmin.getSettings, retry: false, enabled: hasVantios });
  // The catalogue (model names) needs the models grant: without it the ids are shown as they are.
  const models = useQuery({
    queryKey: MODELS_KEY,
    queryFn: vantiosAdmin.getModels,
    retry: false,
    enabled: hasVantios && canChooseModels,
  });
  const names = new Map<string, string>((models.data?.models ?? []).map((m: VantiosModelDto) => [m.id, m.name]));
  const id = settings.data?.lightModel;
  return { settings, names, lightModelName: id ? (names.get(id) ?? id) : undefined };
}

/** «Por modelo» and «Consumo por persona», from the usage VantiOS keeps of the whole company. */
function CompanyBreakdown({ canChooseModels }: { canChooseModels: boolean }) {
  const usage = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  const { settings, names } = useLightModel(true, canChooseModels);
  if ([usage.error, settings.error].some((e) => e instanceof AdminApiError && e.status === 403)) return null;
  if (usage.isError || settings.isError) {
    return (
      <LoadFailure
        message="No se pudo cargar el gasto por modelo y por persona."
        onRetry={() => {
          void usage.refetch();
          void settings.refetch();
        }}
      />
    );
  }
  if (!usage.data || !settings.data) {
    return (
      <div aria-busy="true" className="min-h-96 rounded-xl bg-surface-alt p-5">
        <p className="text-sm text-text-muted">Cargando el gasto por modelo y por persona…</p>
      </div>
    );
  }
  return (
    <>
      <TierCard usage={usage.data} saved={settings.data} names={names} canChooseModels={canChooseModels} />
      <PeopleCard usage={usage.data} />
    </>
  );
}

function AppRow({
  row,
  data,
  licensed,
  onEdit,
}: {
  row: AiUsageOfAppDto;
  data: AiUsageDto;
  licensed: boolean;
  onEdit: (app: AiApp) => void;
}) {
  const app = row.app as AiApp;
  const name = AI_APP_NAMES[app] ?? row.app;
  const state = row.cap ? capState(row.costMicroUsd, row.cap) : null;
  const unknown = allUnknown(row);
  return (
    <li className="grid gap-x-4 gap-y-2 py-4 first:pt-0 last:pb-0 @[640px]/workspace:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] @[640px]/workspace:items-center">
      <div className="flex min-w-0 items-center gap-3">
        <AppMark app={app} />
        <div className="min-w-0">
          {licensed ? (
            <Link
              href={AI_APP_PAGES[app]}
              className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 sm:min-h-6"
            >
              {name}
            </Link>
          ) : (
            <b className="text-text-main">{name}</b>
          )}
          {app === 'vantios' ? <p className="text-xs text-text-muted">Fuera de las demás aplicaciones, y la voz</p> : null}
        </div>
      </div>
      <div className="min-w-0">
        <p className="font-semibold tabular-nums text-text-main">{costText(row)}</p>
        {data.companyCostMicroUsd > 0 && !unknown ? (
          <p className="text-sm text-text-muted">{sharePercent(row.costMicroUsd, data.companyCostMicroUsd)} % del gasto</p>
        ) : null}
        {row.unknownCostUses > 0 ? <p className="text-sm text-text-muted">{unknownUses(row.unknownCostUses)}</p> : null}
      </div>
      <div className="min-w-0 text-sm">
        {row.cap && state ? (
          <>
            <p className="text-text-main">Tope de {formatUsd(row.cap.capCents)}</p>
            <p className={state.reached ? 'font-semibold text-status-danger' : 'text-text-muted'}>
              {unknown ? '' : `Usado al ${state.percent} %. `}
              {state.reached ? 'Se llegó a su tope' : row.cap.onLimit === 'pause' ? 'Al llegar, se frena' : 'Al llegar, avisa y sigue'}
            </p>
          </>
        ) : (
          <>
            <p className="text-text-main">Sin tope propio</p>
            {data.generalCap ? <p className="text-text-muted">Suma para el general</p> : null}
          </>
        )}
      </div>
      {licensed && data.canChange ? (
        <button
          type="button"
          className={`${setupBtn} justify-self-start`}
          aria-label={row.cap ? `Cambiar el tope de ${name}` : `Poner tope a ${name}`}
          onClick={() => onEdit(app)}
        >
          {row.cap ? 'Cambiar' : 'Poner tope'}
        </button>
      ) : null}
    </li>
  );
}

function CompanyView({
  data,
  modules,
  canChooseModels,
}: {
  data: AiUsageDto;
  modules: string[];
  canChooseModels: boolean;
}) {
  const hasVantios = modules.includes(AI_APP_LICENCES.vantios);
  const { lightModelName } = useLightModel(hasVantios, canChooseModels);
  const [editing, setEditing] = useState<AiApp | null>(null);
  const context: CapContext = {
    scope: 'general',
    cap: data.generalCap,
    generalCap: data.generalCap,
    spentMicro: data.companyCostMicroUsd,
    monthStart: data.monthStart,
    hasVantios,
    lightModelName,
  };
  const top = data.byApp.find((a) => a.costMicroUsd > 0);
  const topStat =
    top && data.costMicroUsd > 0 ? (
      <SetupPanelStat
        key="top"
        label="Lo que más gasta"
        value={`${sharePercent(top.costMicroUsd, data.costMicroUsd)} %`}
        hint={`${AI_APP_NAMES[top.app as AiApp] ?? top.app} · ${usd(top.costMicroUsd)}`}
      />
    ) : null;
  const edited = editing ? data.byApp.find((a) => a.app === editing) : undefined;
  return (
    <>
      <CapNotice context={context} />
      <AiSpendPanel data={data} cap={data.generalCap} noCapStatus="Sin tope" extra={topStat} />
      <CapBox context={context} canChange={data.canChange} />
      {data.byApp.length > 0 ? (
        <SetupSection
          id="apps"
          title="Cada aplicación"
          hint={data.generalCap ? 'El tope propio es opcional. Lo que gasta cada una también suma para el general.' : 'El tope de cada una es opcional.'}
        >
          <ul aria-label="Gasto y tope de cada aplicación" className="divide-y divide-border-subtle">
            {data.byApp.map((row) => (
              <AppRow
                key={row.app}
                row={row}
                data={data}
                licensed={modules.includes(AI_APP_LICENCES[row.app as AiApp] ?? '')}
                onEdit={setEditing}
              />
            ))}
          </ul>
        </SetupSection>
      ) : null}
      {hasVantios ? <CompanyBreakdown canChooseModels={canChooseModels} /> : null}
      {editing && edited ? (
        <CapModal
          context={{
            scope: editing,
            cap: edited.cap,
            generalCap: data.generalCap,
            spentMicro: edited.costMicroUsd,
            monthStart: data.monthStart,
            hasVantios,
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

/** Setup → Aplicaciones → Consumo y topes: what the company spends in AI, and up to where. */
export function CompanyAiUsagePage({
  modules,
  canChooseModels = false,
}: {
  modules: string[];
  canChooseModels?: boolean;
}) {
  const query = useQuery({ queryKey: aiUsageKey(), queryFn: () => aiUsage.get(), retry: false });
  return (
    <SpendFrame
      crumb="Aplicaciones"
      title="Consumo y topes"
      description="Lo que gasta la empresa en inteligencia artificial, y hasta dónde."
      query={query}
    >
      {(data) => <CompanyView data={data} modules={modules} canChooseModels={canChooseModels} />}
    </SpendFrame>
  );
}

/** What a VantiOS conversation of this month cost; the server sends it only to who may see them. */
function ConversationCost({ cost }: { cost: VantiosConversationCostDto }) {
  const { conversations, costMicroUsd } = cost;
  return (
    <SetupPanelStat
      label="Por conversación"
      value={costMicroUsd > 0 && microToCents(costMicroUsd) === 0 ? 'Menos de US$ 0,01' : usd(costMicroUsd)}
      hint={`Calculado sobre ${formatCount(conversations)} ${
        conversations === 1 ? 'conversación guardada' : 'conversaciones guardadas'
      } de este mes. No cuenta las pruebas, la voz ni las búsquedas.`}
    />
  );
}

function Kinds({ data, app }: { data: AiUsageDto; app: AiApp }) {
  const name = AI_APP_NAMES[app];
  return (
    <SetupSection id="en-que" title="En qué se gasta">
      {data.byKind.length === 0 ? (
        <p className="text-sm text-text-muted">{name} todavía no tiene consumo este mes.</p>
      ) : (
        <BarList
          layout="above"
          label={`En qué gasta ${name}`}
          max={data.costMicroUsd}
          bars={data.byKind.map((k) => {
            const text = kindText(k.kind, k.uses, app);
            return {
              key: k.kind,
              label: text.label,
              value: k.costMicroUsd,
              detail:
                data.costMicroUsd > 0 && !allUnknown(k)
                  ? `${sharePercent(k.costMicroUsd, data.costMicroUsd)} % · ${text.uses}`
                  : text.uses,
              amount: costText(k),
              note: k.unknownCostUses > 0 ? unknownUses(k.unknownCostUses) : undefined,
            };
          })}
        />
      )}
    </SetupSection>
  );
}

function AppView({ data, app, cost }: { data: AiUsageDto; app: AiApp; cost?: VantiosConversationCostDto }) {
  const context: CapContext = {
    scope: app,
    cap: data.cap,
    generalCap: data.generalCap,
    spentMicro: data.costMicroUsd,
    monthStart: data.monthStart,
    hasVantios: app === 'vantios',
  };
  const general = data.generalCap;
  return (
    <>
      {/* The general cap is what stops VantiOS: its page says so too. */}
      {app === 'vantios' ? (
        <CapNotice context={{ ...context, scope: 'general', cap: general, spentMicro: data.companyCostMicroUsd }} />
      ) : null}
      <CapNotice context={context} />
      <AiSpendPanel
        data={data}
        cap={data.cap}
        icon={<AppMark app={app} size={36} />}
        noCapStatus="Sin tope propio"
        uncapped={{
          before:
            data.companyCostMicroUsd > 0 && !allUnknown(data) ? (
              <SetupPanelStat
                key="share"
                label="Del gasto de la empresa"
                value={`${sharePercent(data.costMicroUsd, data.companyCostMicroUsd)} %`}
                hint={`${usd(data.companyCostMicroUsd)} entre todas las apps`}
              />
            ) : null,
          after: general ? (
            <SetupPanelStat
              key="general-left"
              label="Quedan del general"
              value={usd(Math.max(capState(data.companyCostMicroUsd, general).capMicro - data.companyCostMicroUsd, 0))}
              hint="Lo comparten todas las apps"
            />
          ) : null,
        }}
        extra={cost ? <ConversationCost key="conversation" cost={cost} /> : null}
      />
      <CapBox context={context} canChange={data.canChange} />
      <Kinds data={data} app={app} />
      <Link
        href={COMPANY_USAGE_PAGE}
        className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 sm:min-h-6"
      >
        Ver el total de la empresa y el tope general
      </Link>
    </>
  );
}

/** Setup → an application → Consumo y tope: its month, its cap and what the money goes into. */
export function AppAiUsagePage({ app }: { app: AiApp }) {
  const name = AI_APP_NAMES[app];
  const query = useQuery({ queryKey: aiUsageKey(app), queryFn: () => aiUsage.get(app), retry: false });
  const vantios = useQuery({
    queryKey: USAGE_KEY,
    queryFn: vantiosAdmin.getUsage,
    retry: false,
    enabled: app === 'vantios',
  });
  // Waited for, so the panel does not grow a figure after it is drawn.
  const waiting = app === 'vantios' && vantios.isPending;
  return (
    <SpendFrame
      crumb={name}
      title={`Consumo y tope de ${name}`}
      description={`Cuánto gasta ${name} en inteligencia artificial, y hasta dónde.`}
      query={waiting ? ({ ...query, data: undefined, isError: false, error: null } as UseQueryResult<AiUsageDto>) : query}
    >
      {(data) => <AppView data={data} app={app} cost={vantios.data?.costPerConversation} />}
    </SpendFrame>
  );
}
