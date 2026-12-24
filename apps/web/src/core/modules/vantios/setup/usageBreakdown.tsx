'use client';

import React from 'react';
import Link from 'next/link';
import type { VantiosModelsSettingsDto, VantiosUsageDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { PersonLink, SetupRowCard, SetupSection } from '@/core/setup/components/ui';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import { unknownUses } from './aiUsage';
import { formatUsd } from './money';
import { tiersUsing } from './tiers';
import { microToCents, sharePercent } from './usageMath';

export const MODEL_PAGE = '/setup/administracion/vantios-modelo';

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

function Bar({ percent, label }: { percent: number; label: string }) {
  const shown = Math.min(100, percent);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      className="relative h-2 overflow-hidden rounded-full bg-surface-alt"
    >
      <i className="block h-full origin-left rounded-full bg-primary" style={{ transform: `scaleX(${shown / 100})` }} />
    </div>
  );
}

type Row = { model: string; label: string; usage: VantiosUsageDto['byModel'][number] };

/** What the server stores when a flow did not say its model. */
const UNKNOWN_MODEL = 'unknown';
const NO_COST = 'Sin costo informado';
/** Nobody told what it cost: it is not free. */
const noCost = (u: { costMicroUsd: number; unknownCostUses: number }) => u.costMicroUsd === 0 && u.unknownCostUses > 0;

const personCost = (u: VantiosUsageDto['users'][number]) => (noCost(u) ? NO_COST : formatUsd(u.costCents));

/** One ledger row per model, with the role(s) it has in the saved settings. */
function modelRows(usage: VantiosUsageDto, saved: VantiosModelsSettingsDto): Row[] {
  return usage.byModel.map((m) => {
    const tiers = tiersUsing(saved, m.model);
    return {
      model: m.model,
      label: tiers.length > 0 ? tiers.map((t) => t.name).join(' y ') : 'otro modelo',
      usage: m,
    };
  });
}

/** Width of the card (px) under which its table shows rows as blocks. */
const CARDS_UNDER = 460;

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
      <span className="flex min-w-0 font-semibold">
        <PersonLink id={u.userId} name={u.name} />
      </span>
    ),
  },
  {
    key: 'cost',
    header: 'Consumo del mes',
    width: 170,
    align: 'right',
    cellClassName: 'font-semibold tabular-nums',
    cell: (u) => (
      <>
        {personCost(u)}
        {u.unknownCostUses > 0 && !noCost(u) ? (
          <span className="block text-xs font-normal text-text-muted">{unknownUses(u.unknownCostUses)}</span>
        ) : null}
      </>
    ),
  },
  {
    key: 'share',
    header: 'Parte del gasto',
    minWidth: 170,
    cell: (u) => {
      if (noCost(u)) return <span className="text-text-muted">{unknownUses(u.unknownCostUses)}</span>;
      const share = sharePercent(u.costMicroUsd, total);
      return (
        <span className="flex items-center gap-2">
          <span className="min-w-16 flex-1">
            <Bar percent={share} label={`Parte del gasto de ${u.name}`} />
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

export function TierCard({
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
    <SetupSection
      id="tier"
      title="Por modelo"
      actions={
        canChooseModels ? (
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 sm:min-h-6"
            href={MODEL_PAGE}
          >
            Ver modelo
          </Link>
        ) : null
      }
    >
      {rows.length === 0 ? (
        <Empty title="Sin llamadas a modelos este mes">Acá se reparte el gasto entre el modelo para responder y el económico.</Empty>
      ) : (
        <BarList
          layout="above"
          label="Gasto por modelo"
          max={total}
          bars={rows.map((r) => ({
            key: r.model,
            label: r.model === UNKNOWN_MODEL ? 'Modelo sin informar' : (names.get(r.model) ?? r.model),
            value: r.usage.costMicroUsd,
            detail: noCost(r.usage)
              ? r.model === UNKNOWN_MODEL ? undefined : r.label
              : `${r.label} · ${sharePercent(r.usage.costMicroUsd, total)} %`,
            amount: noCost(r.usage) ? NO_COST : usd(r.usage.costMicroUsd),
            note: `${nf0.format(r.usage.calls)} llamadas · tokens: ${nf1.format(r.usage.tokensIn / 1e6)} M de entrada, ${nf1.format(r.usage.tokensOut / 1e6)} M de salida${
              r.usage.unknownCostUses > 0 && !noCost(r.usage) ? ` · ${unknownUses(r.usage.unknownCostUses)}` : ''
            }`,
          }))}
        />
      )}
    </SetupSection>
  );
}

export function PeopleCard({ usage }: { usage: VantiosUsageDto }) {
  const total = usage.monthToDateMicroUsd;
  return (
    <SetupSection
      id="people"
      title="Consumo por persona"
      hint="Qué parte del gasto total usó cada una. Lo que se hace solo, sin que nadie lo pida, no figura acá."
    >
      {usage.users.length === 0 ? (
        <Empty title="Sin consumo por persona este mes">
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
                title={<PersonLink id={u.userId} name={u.name} />}
                lines={[
                  noCost(u) ? null : `${sharePercent(u.costMicroUsd, total)} % del gasto`,
                  u.unknownCostUses > 0 ? unknownUses(u.unknownCostUses) : null,
                  VANTIOS_USER_CAP_UI_ENABLED ? <CapState key="cap" user={u} /> : null,
                ]}
                aside={<b className="tabular-nums">{personCost(u)}</b>}
              />
            )}
          />
        </div>
      )}
    </SetupSection>
  );
}
