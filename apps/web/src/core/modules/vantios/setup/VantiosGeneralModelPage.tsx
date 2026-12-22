'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { VantiosUsageDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { AppMark } from '@/core/setup/components/home/icons';
import { SetupPageHeader, SetupSection } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import {
  AdminApiError,
  MODELS_KEY,
  MODELS_SETTINGS_KEY,
  USAGE_KEY,
  appModelsKey,
  vantiosAdmin,
} from './adminClient';
import { useLicensedApps } from './licensedApps';
import { formatUsd } from './money';
import { tiersUsing } from './tiers';
import { btn } from './ui';
import { microToCents, monthName } from './usageMath';
import { VantiosModelsSection } from './VantiosModelsSection';

const APP_NAMES = { arconte: 'Arconte', sellium: 'Sellium' } as const;
const usd = (micro: number) => formatUsd(microToCents(micro));

/** Which licensed apps use the general model and which chose their own. */
function WhoUsesIt() {
  const licensed = useLicensedApps();
  // Sellium first, as in the menu.
  const apps = [...licensed.apps].sort().reverse();
  const states = useQueries({
    queries: apps.map((app) => ({
      queryKey: appModelsKey(app),
      queryFn: () => vantiosAdmin.getAppModels(app),
      retry: false,
    })),
  });
  if (!licensed.loading && !licensed.failed && apps.length === 0) return null;
  const failed = licensed.failed || states.some((s) => s.isError);
  const loading = licensed.loading || states.some((s) => s.isPending);
  const retry = () => {
    if (licensed.failed) licensed.retry();
    states.filter((s) => s.isError).forEach((s) => void s.refetch());
  };
  return (
    <SetupSection id="apps-modelo" layout="split" title="Quién lo usa" hint="Cada app puede elegir uno propio.">
      {failed ? (
        <LoadFailure message="No pudimos saber qué usa cada app." onRetry={retry} />
      ) : loading ? (
        <p role="status" className="min-h-24 text-sm text-text-muted">
          Cargando las apps…
        </p>
      ) : (
        <ul aria-label="Apps y su modelo" className="divide-y divide-border-subtle">
          {apps.map((app, i) => (
            <li key={app}>
              <Link
                href={`/setup/${app}/modelo-ia`}
                className="flex min-h-14 items-center gap-3 rounded-lg py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <AppMark app={app} size={24} />
                <span className="min-w-0 flex-1 text-text-main">{APP_NAMES[app]}</span>
                <span className="text-text-muted">{states[i].data?.custom ? 'Usa uno propio' : 'Usa el general'}</span>
                <ChevronRight size={16} aria-hidden="true" className="text-text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SetupSection>
  );
}

function SpendByModel({ usage }: { usage: VantiosUsageDto }) {
  const saved = useQuery({ queryKey: MODELS_SETTINGS_KEY, queryFn: vantiosAdmin.getModelsSettings, retry: false });
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const total = usage.monthToDateMicroUsd;
  return (
    <SetupSection
      id="gasto-modelo"
      layout="split"
      title="Gasto por modelo"
      hint={`En ${monthName(usage.monthStart)}, ${usd(total)} en total.`}
    >
      {usage.byModel.length === 0 ? (
        <p className="text-sm text-text-muted">Todavía no hay consumo este mes.</p>
      ) : (
        <div>
          <BarList
            layout="above"
            label="Gasto por modelo"
            max={total}
            bars={usage.byModel.map((m) => ({
              key: m.model,
              label: models.data?.models.find((c) => c.id === m.model)?.name ?? m.model,
              value: m.costMicroUsd,
              detail: saved.data
                ? tiersUsing(saved.data, m.model)
                    .map((t) => t.name)
                    .join(' y ') || 'otro modelo'
                : undefined,
              amount: usd(m.costMicroUsd),
            }))}
          />
        </div>
      )}
      <Link className={btn} href="/setup/administracion/vantios-consumo">
        Ver consumo
      </Link>
    </SetupSection>
  );
}

/** Setup → VantiOS → Modelo de IA: the model of every app that has none of its own. */
export function VantiosGeneralModelPage() {
  const usage = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  const usageDenied = usage.error instanceof AdminApiError && usage.error.status === 403;
  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'VantiOS' }, { label: 'Modelo de IA' }]}
        title="Modelo de IA general"
        description="El general: responde en todas las apps que no eligieron uno propio."
      />
      <VantiosModelsSection usage={usage.data} />
      <WhoUsesIt />
      {usage.data ? (
        <SpendByModel usage={usage.data} />
      ) : usage.isError && !usageDenied ? (
        <LoadFailure message="No se pudo cargar el gasto del mes." onRetry={() => void usage.refetch()} />
      ) : null}
    </div>
  );
}
