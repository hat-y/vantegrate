'use client';

import React from 'react';
import { DailyChart } from '@/core/components/ui/DailyChart';
import { allUnknown, capState, costText, unknownUses } from '@/core/modules/vantios/setup/aiUsage';
import { formatUsd } from '@/core/modules/vantios/setup/money';
import { microToCents } from '@/core/modules/vantios/setup/usageMath';
import { SetupBoxRow, SetupPageHeader, SetupPanelColumns } from '../ui';
import { AppStatesBox, ReviewBox } from './boxes';
import {
  HREF,
  accessOf,
  useAppFigures,
  useAppStates,
  useReview,
  useAiUsage,
  useUsage,
  type Access,
  type AppFigure,
  type HomeProps,
} from './data';
import { HomeBox, HomeFailure } from './HomeBox';
import { AppMark } from './icons';

const count = new Intl.NumberFormat('es-AR');

function FigureColumn({ figure }: { figure: AppFigure }) {
  const { daily } = figure;
  const format = (value: number) => (daily?.money ? formatUsd(microToCents(value)) : count.format(value));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-lg bg-surface">
          <AppMark app={figure.app} size={28} />
        </span>
        <h2 className="font-display text-base font-semibold">{figure.name}</h2>
      </div>
      {/* Keys: reusing the pulsing node for the figures counts as a layout shift. */}
      {figure.state === 'loading' ? (
        <div key="loading" aria-busy="true" className="min-h-36 animate-pulse rounded-lg bg-panel-line">
          <span className="sr-only">Cargando…</span>
        </div>
      ) : figure.state === 'failed' ? (
        <div className="min-h-36 space-y-2">
          <p role="alert" className="text-sm">
            No pudimos cargar estos números.
          </p>
          <button
            type="button"
            disabled={figure.busy}
            onClick={figure.retry}
            className="min-h-11 rounded-lg border border-panel-line px-4 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-panel-fg sm:min-h-9"
          >
            Reintentar
          </button>
        </div>
      ) : (
        // The height of a column with its chart, so the page does not move when the figures arrive.
        <div key="ready" className="flex min-h-36 flex-col gap-2">
          <p>
            <span className="block font-display text-3xl font-bold tabular-nums">{figure.value}</span>
            <span className="block text-sm text-panel-muted">{figure.label}</span>
          </p>
          {daily?.points.some((point) => point.value > 0) ? (
            <DailyChart
              mini
              tone="panel"
              days={daily.points.map((point) => ({ ...point, projected: false }))}
              title={`${daily.title}: el más alto, ${format(Math.max(...daily.points.map((p) => p.value)))}`}
              caption={daily.title}
              valueHeader={daily.valueHeader}
              formatValue={format}
              formatDay={String}
            />
          ) : null}
          {figure.note ? (
            <p className="text-sm">
              <b className="font-semibold tabular-nums">{figure.note.strong}</b> {figure.note.text}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The company's month, as «Consumo y topes» tells it: without a cap there is no bar nor percent. */
function SpendBox({ access, usage }: { access: Access; usage: ReturnType<typeof useAiUsage> }) {
  if (usage.state === 'denied') return null;
  const data = usage.data;
  const cap = data?.generalCap;
  const percent = data && cap && !allUnknown(data) ? capState(data.costMicroUsd, cap).percent : null;
  return (
    <HomeBox
      id="spend"
      title="Consumo de todas las apps"
      link={access.pages.has(HREF.usage) ? { href: HREF.usage, label: 'Ver consumo' } : undefined}
    >
      {usage.state === 'failed' ? (
        <HomeFailure message="No pudimos cargar el consumo." busy={usage.busy} onRetry={usage.retry} />
      ) : !data ? (
        // One line, like the figure and its bar: three rows here would shrink on arrival.
        <div aria-busy="true" className="h-6 animate-pulse rounded-lg bg-surface-alt">
          <span className="sr-only">Cargando…</span>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <p className="font-semibold tabular-nums text-text-main">
              {cap && !allUnknown(data)
                ? `${costText(data)} de ${formatUsd(cap.capCents)}`
                : allUnknown(data)
                  ? costText(data)
                  : `${costText(data)} este mes`}
            </p>
            {percent !== null ? (
              <>
                <div
                  role="progressbar"
                  aria-label="Consumo del mes"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, percent)}
                  className="h-2 min-w-40 flex-1 overflow-hidden rounded-full bg-primary-soft"
                >
                  <i className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, percent)}%` }} />
                </div>
                <p className="text-sm tabular-nums text-text-muted">{percent} % usado</p>
              </>
            ) : null}
          </div>
          {data.unknownCostUses > 0 ? (
            <p className="text-sm text-text-muted">{unknownUses(data.unknownCostUses)}</p>
          ) : null}
        </>
      )}
    </HomeBox>
  );
}

/** «Resumen de aplicaciones»: one column of figures per licensed app, their state and the spend. */
export function AppsSummary(props: HomeProps) {
  const access = accessOf(props);
  const usage = useUsage(access);
  const spend = useAiUsage(access);
  const figures = useAppFigures(access, usage);
  const review = useReview(access, 'apps');
  const states = useAppStates(access);
  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Resumen de aplicaciones' }]}
        title="Resumen de aplicaciones"
      />
      {figures.length > 0 ? (
        <SetupPanelColumns label="Números de cada aplicación">
          {figures.map((figure) => (
            <FigureColumn key={figure.app} figure={figure} />
          ))}
        </SetupPanelColumns>
      ) : null}
      <SetupBoxRow>
        <ReviewBox review={review} />
        <AppStatesBox states={states} title="Cómo están" />
      </SetupBoxRow>
      <SpendBox access={access} usage={spend} />
    </div>
  );
}
