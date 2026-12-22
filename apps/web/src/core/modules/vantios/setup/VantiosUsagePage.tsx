'use client';

import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type {
  VantiosLimitAction,
  VantiosModelDto,
  VantiosModelsSettingsDto,
  VantiosSettingsDto,
  VantiosUsageDto,
} from '@vantegrate/api-types';
import { MODELS_KEY, USAGE_KEY, vantiosAdmin } from './adminClient';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import { formatUsd } from './money';
import { type SettingsEditor, EditorForm, SettingsPageFrame, useSettingsEditor } from './settingsEditor';
import { tiersUsing, type TierKey } from './tiers';
import { UsageChart } from './UsageChart';
import {
  MICRO_PER_CENT,
  microToCents,
  monthLabel,
  monthName,
  monthSeries,
  nextMonthName,
  projectedMonthMicro,
  sharePercent,
} from './usageMath';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { SetupRowCard } from '@/core/setup/components/ui';
import { Field, cardClass, inputClass } from './ui';
import { VantiosModelsSection } from './VantiosModelsSection';

// The api-types package has no runtime module: enum values are written as their wire strings.
const DEGRADE = 'degrade' as VantiosLimitAction;
const PAUSE = 'pause' as VantiosLimitAction;

const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const usd = (micro: number) => formatUsd(microToCents(micro));

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-7 text-center text-sm text-text-muted">
      <b className="text-text-main">{title}</b>
      <span>{children}</span>
    </div>
  );
}

function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'neutral'; children: React.ReactNode }) {
  const toneClass = {
    ok: 'bg-status-success-soft text-status-success',
    warn: 'bg-status-warning-soft text-status-warning',
    bad: 'bg-status-danger-soft text-status-danger',
    neutral: 'border border-border-subtle bg-surface-alt text-text-muted',
  }[tone];
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${toneClass}`}>
      {children}
    </span>
  );
}

function Bar({ percent, label, tone = 'primary', thin = false }: { percent: number; label: string; tone?: 'primary' | 'warn' | 'bad'; thin?: boolean }) {
  const shown = Math.min(100, percent);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      className={`relative overflow-hidden rounded-full bg-border-subtle ${thin ? 'h-1.5' : 'h-2'}`}
    >
      <i
        className={`block h-full origin-left rounded-full motion-safe:transition-transform ${
          tone === 'bad' ? 'bg-status-danger' : tone === 'warn' ? 'bg-status-warning' : 'bg-primary'
        }`}
        style={{ transform: `scaleX(${shown / 100})` }}
      />
    </div>
  );
}

function Kpi({ label, value, children }: { label: string; value: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border-subtle bg-surface p-3.5 sm:p-4">
      <span className="text-xs font-medium tracking-wide text-text-muted">{label}</span>
      <span className="font-display text-xl font-bold tabular-nums text-text-main sm:text-2xl">{value}</span>
      {children}
    </div>
  );
}

const hint = 'text-sm text-text-muted';
const tierSwatch: Record<TierKey | 'other', string> = {
  light: 'bg-status-info',
  standard: 'bg-primary',
  other: 'bg-border-strong',
};

type Row = { model: string; label: string; tier: TierKey | 'other'; usage: VantiosUsageDto['byModel'][number] };

/** One ledger row per model, with the role(s) it has in the saved settings (principal, ahorro). */
function modelRows(usage: VantiosUsageDto, saved: VantiosModelsSettingsDto): Row[] {
  return usage.byModel.map((m) => {
    const tiers = tiersUsing(saved, m.model);
    return {
      model: m.model,
      label: tiers.length > 0 ? tiers.map((t) => t.name).join(' y ') : 'Otro modelo',
      tier: tiers[0]?.key ?? 'other',
      usage: m,
    };
  });
}

/** Width of the card (px) under which its table shows rows as blocks. */
const CARDS_UNDER = 460;

const modelColumns = (total: number, names: Map<string, string>): DataTableColumn<Row>[] => [
  {
    key: 'model',
    header: 'Modelo',
    minWidth: 180,
    cell: (r) => (
      <span className="flex items-start gap-2">
        <span aria-hidden="true" className={`mt-1.5 h-2.5 w-2.5 flex-none rounded-sm ${tierSwatch[r.tier]}`} />
        <span className="min-w-0">
          <b className="text-text-main">{r.label}</b>{' '}
          <span className={hint}>{sharePercent(r.usage.costMicroUsd, total)} %</span>
          <span className="block truncate text-text-muted" title={names.get(r.model) ?? r.model}>
            {names.get(r.model) ?? r.model}
          </span>
        </span>
      </span>
    ),
  },
  {
    key: 'calls',
    header: 'Llamadas',
    width: 112,
    align: 'right',
    cellClassName: 'tabular-nums',
    cell: (r) => nf0.format(r.usage.calls),
  },
  {
    key: 'tokens',
    header: 'Tokens ent. / sal.',
    width: 170,
    align: 'right',
    cellClassName: 'tabular-nums',
    cell: (r) => `${nf1.format(r.usage.tokensIn / 1e6)} M / ${nf1.format(r.usage.tokensOut / 1e6)} M`,
  },
  {
    key: 'cost',
    header: 'Gasto',
    width: 110,
    align: 'right',
    cellClassName: 'font-semibold tabular-nums',
    cell: (r) => usd(r.usage.costMicroUsd),
  },
];

const appColumns = (total: number): DataTableColumn<VantiosUsageDto['byApp'][number]>[] => [
  {
    key: 'app',
    header: 'App',
    minWidth: 160,
    rowHeader: true,
    cell: (a) => (
      <>
        <b className="font-semibold text-text-main">{a.label}</b>{' '}
        <span className={hint}>{sharePercent(a.costMicroUsd, total)} %</span>
      </>
    ),
  },
  {
    key: 'uses',
    header: 'Usos',
    width: 100,
    align: 'right',
    cellClassName: 'tabular-nums',
    cell: (a) => nf0.format(a.uses),
  },
  {
    key: 'cost',
    header: 'Gasto',
    width: 110,
    align: 'right',
    cellClassName: 'font-semibold tabular-nums',
    cell: (a) => usd(a.costMicroUsd),
  },
];

function CapState({ user }: { user: VantiosUsageDto['users'][number] }) {
  if (user.capCents == null) return <span className="text-text-muted">Sin tope</span>;
  if (user.capReached) {
    return <span className="font-semibold text-status-danger">Tope alcanzado ({formatUsd(user.capCents)})</span>;
  }
  return (
    <span className="text-text-muted">
      {user.capPercent ?? 0} % de {formatUsd(user.capCents)}
    </span>
  );
}

const personColumns = (total: number): DataTableColumn<VantiosUsageDto['users'][number]>[] => [
  {
    key: 'person',
    header: 'Persona',
    minWidth: 170,
    rowHeader: true,
    cell: (u) => (
      <b className="block truncate font-semibold text-text-main" title={u.name}>
        {u.name}
      </b>
    ),
  },
  {
    key: 'cost',
    header: 'Consumo del mes',
    width: 170,
    align: 'right',
    cellClassName: 'font-semibold tabular-nums',
    cell: (u) => formatUsd(u.costCents),
  },
  {
    key: 'share',
    header: 'Parte del gasto',
    minWidth: 170,
    cell: (u) => {
      const share = sharePercent(u.costMicroUsd, total);
      return (
        <span className="flex items-center gap-2">
          <span className="min-w-16 flex-1">
            <Bar percent={share} label={`Parte del gasto de ${u.name}`} thin />
          </span>
          <span className="w-10 text-right text-xs font-semibold tabular-nums">{share} %</span>
        </span>
      );
    },
  },
  ...(VANTIOS_USER_CAP_UI_ENABLED
    ? [
        {
          key: 'cap',
          header: 'Tope',
          width: 190,
          cell: (u: VantiosUsageDto['users'][number]) => <CapState user={u} />,
        },
      ]
    : []),
];

function TierCard({
  usage,
  saved,
  names,
  canChooseModels,
}: {
  usage: VantiosUsageDto;
  saved: VantiosModelsSettingsDto;
  names: Map<string, string>;
  canChooseModels: boolean;
}) {
  const rows = modelRows(usage, saved);
  const total = usage.monthToDateMicroUsd;
  return (
    <section className={cardClass} aria-labelledby="h-tier">
      <header className="mb-3">
        <h2 id="h-tier" className="font-display text-xl font-semibold text-text-main">
          Por modelo
        </h2>
        <p className={`${hint} mt-0.5`}>
          VantiOS responde con el modelo principal y pasa al de ahorro cuando se llega al presupuesto con la política de
          degradar.
          {canChooseModels ? (
            <>
              {' '}
              Se cambian en{' '}
              <Link className="font-semibold text-primary underline underline-offset-2" href="#modelos">
                Modelos
              </Link>
              , más abajo.
            </>
          ) : null}
        </p>
      </header>
      {rows.length === 0 ? (
        <Empty title="Sin llamadas a modelos este mes">Acá se reparte el gasto entre el modelo principal y el de ahorro.</Empty>
      ) : (
        <>
          <div
            role="img"
            aria-label={`Reparto del gasto: ${rows
              .map((r) => `${r.label} ${sharePercent(r.usage.costMicroUsd, total)} %`)
              .join(', ')}`}
            className="mb-3 flex h-6 overflow-hidden rounded-md"
          >
            {rows.map((r) => (
              <i
                key={r.model}
                className={`block h-full border-r-2 border-surface last:border-r-0 ${tierSwatch[r.tier]}`}
                style={{ width: `${(r.usage.costMicroUsd / Math.max(total, 1)) * 100}%` }}
              />
            ))}
          </div>
          <div className="overflow-hidden rounded-lg border border-border-subtle">
            <DataTable
              rows={rows}
              columns={modelColumns(total, names)}
              rowKey={(r) => r.model}
              ariaLabel="Gasto por modelo"
              cardBreakpoint={CARDS_UNDER}
              renderMobileCard={(r) => (
                <SetupRowCard
                  title={r.label}
                  lines={[
                    names.get(r.model) ?? r.model,
                    `${sharePercent(r.usage.costMicroUsd, total)} % del gasto · ${nf0.format(r.usage.calls)} llamadas`,
                  ]}
                  aside={<b className="tabular-nums">{usd(r.usage.costMicroUsd)}</b>}
                />
              )}
            />
          </div>
        </>
      )}
    </section>
  );
}

function AppCard({ usage }: { usage: VantiosUsageDto }) {
  const total = usage.monthToDateMicroUsd;
  return (
    <section className={cardClass} aria-labelledby="h-app">
      <header className="mb-3">
        <h2 id="h-app" className="font-display text-xl font-semibold text-text-main">
          Por app
        </h2>
        <p className={`${hint} mt-0.5`}>
          Gasto y usos del mes de cada app. «Sin app» reúne lo que no sale de una conversación, como la voz.
        </p>
      </header>
      {usage.byApp.length === 0 ? (
        <Empty title="Sin consumo por app este mes">Acá se reparte el gasto entre Arconte y Sellium.</Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border-subtle">
          <DataTable
            rows={usage.byApp}
            columns={appColumns(total)}
            rowKey={(a) => a.app ?? 'none'}
            ariaLabel="Gasto del mes por app"
            cardBreakpoint={CARDS_UNDER}
            renderMobileCard={(a) => (
              <SetupRowCard
                title={a.label}
                lines={[`${sharePercent(a.costMicroUsd, total)} % del gasto · ${nf0.format(a.uses)} usos`]}
                aside={<b className="tabular-nums">{usd(a.costMicroUsd)}</b>}
              />
            )}
          />
        </div>
      )}
    </section>
  );
}

function PeopleCard({ usage }: { usage: VantiosUsageDto }) {
  const total = usage.monthToDateMicroUsd;
  return (
    <section className={cardClass} aria-labelledby="h-people">
      <header className="mb-3">
        <h2 id="h-people" className="font-display text-xl font-semibold text-text-main">
          Consumo por persona
        </h2>
        <p className={`${hint} mt-0.5`}>
          Ordenado por gasto del mes. La parte es el porcentaje del gasto total del cliente.
        </p>
      </header>
      {usage.users.length === 0 ? (
        <Empty title="Nadie usó VantiOS este mes">
          Acá vas a ver cuánto consumió cada persona y qué parte del gasto es suya.
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border-subtle">
          <DataTable
            rows={usage.users}
            columns={personColumns(total)}
            rowKey={(u) => u.userId}
            ariaLabel="Consumo del mes por persona"
            cardBreakpoint={CARDS_UNDER}
            renderMobileCard={(u) => (
              <SetupRowCard
                title={u.name}
                lines={[
                  `${sharePercent(u.costMicroUsd, total)} % del gasto`,
                  VANTIOS_USER_CAP_UI_ENABLED ? <CapState key="cap" user={u} /> : null,
                ]}
                aside={<b className="tabular-nums">{formatUsd(u.costCents)}</b>}
              />
            )}
          />
        </div>
      )}
    </section>
  );
}

function CapsPanel({
  editor,
  lightModelName,
  effect,
}: {
  editor: SettingsEditor;
  lightModelName: string;
  effect: string;
}) {
  const { draft, errors, update } = editor;
  return (
    <aside className={`${cardClass} lg:self-start`} aria-labelledby="h-caps">
      <header className="mb-2">
        <h2 id="h-caps" className="font-display text-xl font-semibold text-text-main">
          Topes
        </h2>
        <p className={`${hint} mt-0.5`}>Se aplican al guardar y rigen desde el momento del cambio.</p>
      </header>
      <div className="space-y-4">
        <Field
          id="budget"
          label="Presupuesto mensual del cliente (USD)"
          hint="Se guarda en centavos, sin redondeos. Se renueva el día 1 de cada mes a las 00:00, hora de Buenos Aires."
          error={errors['/monthlyBudgetCents']}
        >
          {(aria) => (
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                US$
              </span>
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                className={`${inputClass} text-right tabular-nums`}
                value={editor.budgetText}
                onChange={(e) => editor.onBudgetChange(e.target.value)}
                onBlur={editor.onBudgetBlur}
              />
            </div>
          )}
        </Field>
        <Field
          id="warnAtPercent"
          label="Avisar al llegar a (%)"
          hint="Se avisa a quienes tienen el permiso «Ver consumo» y se muestra un banner."
          error={errors['/warnAtPercent']}
        >
          {(aria) => (
            <input
              {...aria}
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              step={1}
              className={`${inputClass} text-right tabular-nums`}
              value={draft.warnAtPercent}
              onChange={(e) => update({ warnAtPercent: Number.parseInt(e.target.value, 10) || 0 })}
            />
          )}
        </Field>
        {VANTIOS_USER_CAP_UI_ENABLED ? (
          <Field
            id="userCap"
            label="Tope mensual por persona (opcional)"
            hint="En USD, se guarda en centavos. Vacío = sin tope por persona. Cada persona tiene el suyo: al llegar, se aplica «Al llegar al presupuesto» solo a esa persona y el resto sigue."
            error={errors['/userMonthlyCapCents']}
          >
            {(aria) => (
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                  US$
                </span>
                <input
                  {...aria}
                  type="text"
                  inputMode="decimal"
                  placeholder="Sin tope"
                  className={`${inputClass} text-right tabular-nums`}
                  value={editor.capInput}
                  onChange={(e) => editor.onCapChange(e.target.value)}
                  onBlur={editor.onCapBlur}
                />
              </div>
            )}
          </Field>
        ) : null}
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-text-main">Al llegar al presupuesto</legend>
          {(
            [
              [
                DEGRADE,
                'Degradar al modelo ligero',
                `VantiOS sigue respondiendo, con menos capacidad (${lightModelName}), hasta que arranque el mes siguiente, para todas las personas del cliente.`,
              ],
              [
                PAUSE,
                'Pausar VantiOS',
                'El chat avisa que está en pausa y no gasta nada más hasta el 1 del mes siguiente, para todas las personas del cliente.',
              ],
            ] as const
          ).map(([value, title, text]) => (
            <label
              key={value}
              className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm text-text-main transition-colors ${
                draft.onLimit === value ? 'border-primary bg-primary-soft' : 'border-border-subtle hover:border-border-strong'
              }`}
            >
              <input
                type="radio"
                name="onLimit"
                value={value}
                checked={draft.onLimit === value}
                onChange={() => update({ onLimit: value })}
                className="mt-1 accent-primary"
              />
              <span>
                <b className="block">{title}</b>
                <span className={hint}>{text}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
      <p className="mt-3 border-t border-border-subtle pt-3 text-xs text-text-muted" aria-live="polite">
        {effect}
      </p>
    </aside>
  );
}

function UsageForm({ initial, canChooseModels }: { initial: VantiosSettingsDto; canChooseModels: boolean }) {
  const editor = useSettingsEditor(initial);
  const { draft, saved } = editor;
  const usageQuery = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  // The catalogue (model names) needs the models grant: without it the ids are shown as they are.
  const models = useQuery({
    queryKey: MODELS_KEY,
    queryFn: vantiosAdmin.getModels,
    retry: false,
    enabled: canChooseModels,
  });
  const names = new Map<string, string>((models.data?.models ?? []).map((m: VantiosModelDto) => [m.id, m.name]));

  const usage = usageQuery.data;
  const budgetMicro = draft.monthlyBudgetCents * MICRO_PER_CENT;
  const spent = usage?.monthToDateMicroUsd ?? 0;
  const projected = usage ? projectedMonthMicro(usage) : 0;
  const pct = sharePercent(spent, budgetMicro);
  const projectedPct = sharePercent(projected, budgetMicro);
  const warn = draft.warnAtPercent;
  const noBudget = budgetMicro <= 0;
  const reached = usage ? (noBudget ? spent > 0 : pct >= 100) : false;
  const warned = usage ? (noBudget ? spent > 0 : pct >= warn) : false;
  const barTone = reached ? 'bad' : warned ? 'warn' : 'primary';
  const month = usage?.monthStart ?? '';
  const todayDay = usage ? Number(usage.today.slice(8, 10)) : 0;
  const topUser = usage?.users[0];
  const lightModelName = names.get(draft.lightModel) ?? draft.lightModel;
  const after =
    draft.onLimit === PAUSE
      ? 'VantiOS se pausa hasta el próximo mes.'
      : 'VantiOS va a responder con el modelo ligero.';

  const effect = !usage
    ? ''
    : spent === 0
      ? 'Con este presupuesto, nada está afectado todavía.'
      : reached
        ? 'Con este presupuesto hoy: el límite ya está aplicado.'
        : warned
          ? 'Con este presupuesto hoy: 1 aviso activo.'
          : 'Con este presupuesto hoy: el cliente está dentro del aviso.';

  return (
    <EditorForm editor={editor} className="space-y-5">
      {usage && (reached || warned) ? (
        <p
          role="status"
          className={`rounded-lg border p-3 text-sm font-medium ${
            reached
              ? 'border-status-danger bg-status-danger-soft text-status-danger'
              : 'border-status-warning bg-status-warning-soft text-status-warning'
          }`}
        >
          {reached
            ? `El cliente llegó al presupuesto de ${formatUsd(draft.monthlyBudgetCents)}. ${
                draft.onLimit === PAUSE
                  ? `VantiOS está en pausa para todos hasta el 1 de ${nextMonthName(month)}.`
                  : `VantiOS responde con el modelo ligero hasta el 1 de ${nextMonthName(month)}.`
              }`
            : `Tu equipo usó el ${pct} % del tope mensual (${usd(spent)} de ${formatUsd(draft.monthlyBudgetCents)}). Al llegar al 100 %, ${after}`}
        </p>
      ) : null}

      {usageQuery.isPending ? (
        <p className="text-sm text-text-muted">Cargando consumo…</p>
      ) : usageQuery.isError ? (
        <LoadFailure message="No se pudo cargar el consumo del mes." onRetry={() => void usageQuery.refetch()} />
      ) : null}

      {usage ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="neutral">{monthLabel(month)} · hora de Buenos Aires</Pill>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <Kpi label="Gastado este mes" value={usd(spent)}>
              <Bar percent={pct} tone={barTone} label="Consumo del mes" />
              <span className={`${hint} tabular-nums`}>
                {nf1.format(noBudget ? 0 : (spent / budgetMicro) * 100)} % del presupuesto · al día {todayDay}
              </span>
            </Kpi>
            <Kpi label="Presupuesto del mes" value={formatUsd(draft.monthlyBudgetCents)}>
              <span className={hint}>Se renueva el 1 de {nextMonthName(month)}</span>
              <span className={hint}>
                Aviso al {warn} % ({usd((budgetMicro * warn) / 100)})
              </span>
            </Kpi>
            <Kpi label="Proyección a fin de mes" value={spent === 0 ? '—' : usd(projected)}>
              <span className={`${hint} tabular-nums`}>{spent === 0 ? '' : `${nf0.format(projectedPct)} % del presupuesto`}</span>
              {spent === 0 ? (
                <Pill tone="neutral">Sin datos todavía</Pill>
              ) : projectedPct > 100 ? (
                <Pill tone="bad">Supera el presupuesto</Pill>
              ) : projectedPct >= warn ? (
                <Pill tone="warn">Cerca del tope</Pill>
              ) : (
                <Pill tone="ok">Dentro del presupuesto</Pill>
              )}
            </Kpi>
            <Kpi label="Mayor parte del gasto" value={topUser && spent > 0 ? `${sharePercent(topUser.costMicroUsd, spent)} %` : '—'}>
              <span className={hint}>
                {topUser && spent > 0
                  ? `${topUser.name} · ${usage.users.length} ${usage.users.length === 1 ? 'persona lo usó' : 'personas lo usaron'}`
                  : 'Nadie lo usó todavía'}
              </span>
            </Kpi>
          </div>
        </>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-5">
          {usage ? (
            <>
              <section className={cardClass} aria-labelledby="h-day">
                <header className="mb-3">
                  <h2 id="h-day" className="font-display text-xl font-semibold text-text-main">
                    Gasto por día
                  </h2>
                  <p className={`${hint} mt-0.5`}>
                    Del 1 al {usage.daysInMonth} de {monthName(month)}. Lo que falta del mes es una proyección con el
                    ritmo de las últimas semanas.
                  </p>
                </header>
                {spent === 0 ? (
                  <Empty title="Todavía no hay consumo este mes">
                    Cuando alguien use VantiOS vas a ver acá el gasto de cada día.
                  </Empty>
                ) : (
                  <UsageChart
                    days={monthSeries(usage)}
                    paceMicro={Math.round(budgetMicro / usage.daysInMonth)}
                    todayDay={todayDay}
                    monthName={monthName(month)}
                    spentMicro={spent}
                    projectedMicro={projected}
                  />
                )}
              </section>
              <TierCard usage={usage} saved={saved} names={names} canChooseModels={canChooseModels} />
              <AppCard usage={usage} />
            </>
          ) : null}
          {canChooseModels ? (
            <VantiosModelsSection budgetCents={draft.monthlyBudgetCents} onSaved={editor.applyModels} />
          ) : null}
          {usage ? <PeopleCard usage={usage} /> : null}
        </div>
        <CapsPanel editor={editor} lightModelName={lightModelName} effect={effect} />
      </div>
    </EditorForm>
  );
}

/**
 * Setup → VantiOS → Consumo y topes (artboard 03/04, S20-S21): this month's spend, the pace to
 * the end of the month, who spent it (consumption and share, no per-person cap: it is hidden
 * behind `VANTIOS_USER_CAP_UI_ENABLED`), and the client's budget, alert and cap policy.
 * Needs `setup:manage`.
 */
export function VantiosUsagePage({ canChooseModels = false }: { canChooseModels?: boolean }) {
  return (
    <SettingsPageFrame
      title="Consumo y topes"
      description="Cuánto gasta tu organización con VantiOS, quién lo usa y hasta dónde puede llegar en el mes."
    >
      {(settings) => <UsageForm initial={settings} canChooseModels={canChooseModels} />}
    </SettingsPageFrame>
  );
}
