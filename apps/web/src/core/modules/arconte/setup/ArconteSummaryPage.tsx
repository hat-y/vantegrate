'use client';

import React from 'react';
import Link from 'next/link';
import { Bell, CheckCircle2, Inbox, Sparkles } from 'lucide-react';
import { DailyChart } from '@/core/components/ui/DailyChart';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { AppMark } from '@/core/setup/components/home/icons';
import { useSource } from '@/core/setup/components/home/source';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import {
  SetupBoxRow,
  SetupPageHeader,
  SetupPanel,
  SetupPanelStat,
  SetupPanelStats,
  SetupRow,
  SetupRows,
  setupPanelBtn,
} from '@/core/setup/components/ui';
import { ARCONTE_SETTINGS_KEY } from '@/core/setup/queryKeys';
import { VANTIOS_MODELS_PERMISSION } from '@/core/setup/vantiosSection';
import { appModelsKey, vantiosAdmin } from '@/core/modules/vantios/setup/adminClient';
import { arconteDocuments } from '../lib/client';
import { STATUS_LABEL, type ArconteInsights, type ArconteSettings, type DocumentStatus } from '../lib/contract';
import { formatNumber, formatSeconds } from '../lib/format';
import { Bars, SourceBox } from './boxes';
import { DAYS, sourceBars, useInsights } from './data';

const int = (n: number) => formatNumber(n, 0, 0);

function DocumentsPerDay({ series }: { series: ArconteInsights['series'] }) {
  // DailyChart keys its bars by day of the month: a longer series would repeat them.
  const points = series.slice(-DAYS).map((slice) => {
    const [, month, day] = slice.key.split('-');
    return { day: Number(day), label: `${day}/${month}`, value: slice.total, projected: false };
  });
  return (
    <div className="mt-5 border-t border-panel-line pt-5">
      <h3 className="mb-3 font-display text-base font-semibold">Documentos por día</h3>
      <DailyChart
        tone="panel"
        days={points}
        today={points.at(-1)?.day}
        title={`Documentos por día, últimos ${DAYS} días`}
        caption="Documentos por día"
        valueHeader="Documentos"
        formatValue={int}
        formatDay={(day) => points.find((p) => p.day === day)?.label ?? String(day)}
      />
    </div>
  );
}

function FiguresPanel({ insights }: { insights: ReturnType<typeof useInsights> }) {
  if (insights.state === 'denied') return null;
  if (insights.state === 'failed') {
    return <LoadFailure message="No pudimos cargar los números de Arconte." busy={insights.busy} onRetry={insights.retry} />;
  }
  const data = insights.data;
  if (!data) {
    return (
      <div
        aria-busy="true"
        className="min-h-[45rem] animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-[36.5rem]"
      >
        <span className="sr-only">Cargando…</span>
      </div>
    );
  }
  const share = data.read ? Math.floor((data.untouched * 100) / data.read) : null;
  return (
    <SetupPanel
      id="arconte"
      title="Arconte"
      subtitle={`Últimos ${DAYS} días`}
      icon={<AppMark app="arconte" size={32} />}
      action={
        <Link href="/arconte/estadisticas" className={`${setupPanelBtn} max-sm:w-full`}>
          Ver estadísticas
        </Link>
      }
    >
      <SetupPanelStats>
        <SetupPanelStat label="Documentos recibidos" value={int(data.received)} />
        <SetupPanelStat
          label="Leídos sin tocar"
          value={share === null ? '—' : `${share} %`}
          hint={`${int(data.untouched)} de ${int(data.read)} leídos`}
        >
          <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-panel-line">
            <i className="block h-full rounded-full bg-panel-accent" style={{ width: `${share ?? 0}%` }} />
          </div>
        </SetupPanelStat>
        <SetupPanelStat label="Esperan a una persona" value={int(data.waiting)} hint="En revisión o sin aprobar" />
        <SetupPanelStat
          label="Tiempo de lectura"
          value={data.averageSeconds ? formatSeconds(Number(data.averageSeconds) * 1000) : '—'}
          hint="Promedio por documento"
        />
      </SetupPanelStats>
      {data.granularity === 'day' && data.series.length ? (
        <DocumentsPerDay series={data.series} />
      ) : null}
    </SetupPanel>
  );
}

/** Where the documents are now; the statuses a person reads as one are added up. */
function statusBars(data: ArconteInsights) {
  const of = (...statuses: DocumentStatus[]) =>
    data.byStatus
      .filter((slice) => (statuses as string[]).includes(slice.key))
      .reduce((sum, slice) => sum + slice.total, 0);
  return (
    [
      ['approved', 'Aprobados', of('approved', 'exported')],
      ['waiting', 'Esperan a una persona', of('review', 'validated')],
      ['processing', STATUS_LABEL.processing, of('processing')],
      ['error', 'Con error', of('error')],
    ] as const
  )
    .filter(([, , value]) => value > 0)
    .map(([key, label, value]) => ({ key, label, value, amount: int(value) }));
}

function channelsOf({ features }: ArconteSettings): string {
  const on = [features.EmailIntake ? 'Correo' : '', features.WhatsAppIntake ? 'WhatsApp' : ''].filter(Boolean);
  return on.length ? on.join(' y ') : 'Subida manual';
}

function Lead({ icon: Icon }: { icon: typeof Inbox }) {
  return (
    <span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">
      <Icon className="size-4" aria-hidden="true" />
    </span>
  );
}

/** «Modelo de IA» is a page of its own, only for who may choose models. */
function ModelRow() {
  const { permissions } = useEffectivePermissions();
  const models = useSource(
    appModelsKey('arconte'),
    () => vantiosAdmin.getAppModels('arconte'),
    permissions.has(VANTIOS_MODELS_PERMISSION),
  );
  if (models.state === 'denied') return null;
  return (
    <SetupRow
      href="/setup/arconte/modelo-ia"
      lead={<Lead icon={Sparkles} />}
      title="Modelo de IA"
      detail=""
      aside={models.data ? (models.data.custom ? 'Uno propio' : 'Igual que el general') : undefined}
    />
  );
}

function SettingsList() {
  const settings = useSource(ARCONTE_SETTINGS_KEY, () => arconteDocuments.settings());
  return (
    <SourceBox id="settings" title="Ajustes de Arconte" source={settings} failure="No pudimos cargar los ajustes.">
      {(data) => (
        <SetupRows>
          <SetupRow
            href="/setup/arconte/canales"
            lead={<Lead icon={Inbox} />}
            title="Canales y exportación"
            detail=""
            aside={channelsOf(data)}
          />
          <SetupRow
            href="/setup/arconte/lectura"
            lead={<Lead icon={CheckCircle2} />}
            title="Lectura y aprobación"
            detail=""
            aside={`Confianza ${data.confidenceThreshold} %`}
          />
          <SetupRow
            href="/setup/arconte/alertas"
            lead={<Lead icon={Bell} />}
            title="Alertas"
            detail=""
            aside={data.features.Alerts ? 'Encendidas' : 'Apagadas'}
          />
          <ModelRow />
        </SetupRows>
      )}
    </SourceBox>
  );
}

/** «Resumen de Arconte»: what came in during the last days and how the app is set. */
export function ArconteSummaryPage() {
  const insights = useInsights();
  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Arconte' }, { label: 'Resumen de Arconte' }]}
        title="Resumen de Arconte"
      />
      <FiguresPanel insights={insights} />
      {insights.state === 'denied' ? null : (
        <SetupBoxRow>
          <SourceBox
            id="sources"
            title="Cómo llegaron"
            link={{ href: '/setup/arconte/canales', label: 'Ver canales' }}
            source={insights}
            failure="No pudimos ver cómo llegaron."
          >
            {(data) => <Bars bars={sourceBars(data)} label="Documentos por canal de ingreso" max={data.received} />}
          </SourceBox>
          <SourceBox
            id="statuses"
            title="En qué están"
            link={{ href: '/setup/arconte/lectura', label: 'Ver aprobación' }}
            source={insights}
            failure="No pudimos ver en qué están."
          >
            {(data) => <Bars bars={statusBars(data)} label="Documentos por estado" max={data.received} />}
          </SourceBox>
        </SetupBoxRow>
      )}
      <SettingsList />
    </div>
  );
}
