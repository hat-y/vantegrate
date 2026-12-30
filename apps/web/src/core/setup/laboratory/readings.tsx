'use client';

import React from 'react';
import type { LabReadingDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { formatSeconds } from '@/core/modules/arconte/lib/format';
import { SetupRowCard, SetupSection, setupBtn } from '@/core/setup/components/ui';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';
import { Lines } from './Lines';
import { fieldLabel, formatMicroUsd, formatValue, NOT_READ, warningOf } from './values';

const costOf = ({ costMicroUsd }: LabReadingDto) =>
  costMicroUsd === undefined || costMicroUsd === null ? 'Sin costo informado' : formatMicroUsd(costMicroUsd);

const tookOf = (reading: LabReadingDto) =>
  [
    typeof reading.latencyMs === 'number' ? formatSeconds(reading.latencyMs) : null,
    // A call that failed before any model worked has no cost to report.
    reading.error && typeof reading.costMicroUsd !== 'number' ? null : costOf(reading),
    reading.provider,
  ]
    .filter(Boolean)
    .join(' · ');

/** What a reading says of a datum; the lines count as one, with everything they say. */
function valueIn(reading: LabReadingDto, field: string): string | undefined {
  if (field !== 'lines') return reading.fields.find((f) => f.field === field)?.value;
  return reading.lines.length > 0 ? JSON.stringify(reading.lines) : undefined;
}

function shownValue(reading: LabReadingDto, field: string): string {
  const value = valueIn(reading, field);
  if (value === undefined) return NOT_READ;
  if (field === 'lines') return String(reading.lines.length);
  return formatValue(field, value, valueIn(reading, 'currency'));
}

const warningIn = (reading: LabReadingDto, field: string) =>
  warningOf(field, valueIn(reading, field), valueIn(reading, 'supplierForeign') === 'true');

/** Two readings, both with data: otherwise there is nothing to compare. */
const areComparable = (results: LabReadingDto[]) => results.length > 1 && results.every((r) => !r.error);

type Row = { field: string; label: string; differs: boolean; warned: boolean };

/** Every datum somebody read: first what differs or cannot be, then the order of the review screen. */
function rowsOf(results: LabReadingDto[]): Row[] {
  const comparable = areComparable(results);
  const rows = ARCONTE_FIELDS.filter(({ apiName }) => results.some((r) => valueIn(r, apiName) !== undefined)).map(
    ({ apiName, label }) => ({
      field: apiName,
      label: fieldLabel(apiName, label),
      differs: comparable && new Set(results.map((r) => valueIn(r, apiName))).size > 1,
      warned: results.some((r) => warningIn(r, apiName) !== undefined),
    }),
  );
  const first = (r: Row) => r.differs || r.warned;
  return [...rows.filter(first), ...rows.filter((r) => !first(r))];
}

function summary(results: LabReadingDto[], rows: Row[], same: string): string | undefined {
  const differences = rows.filter((r) => r.differs).length;
  const warned = rows.filter((r) => r.warned).length;
  const compared =
    differences === 0
      ? same
      : `${differences} ${differences === 1 ? 'dato distinto' : 'datos distintos'}`;
  const parts = [
    areComparable(results) ? compared : null,
    warned > 0 ? `${warned} ${warned === 1 ? 'dato' : 'datos'} para revisar` : null,
  ];
  return parts.filter(Boolean).join(' · ') || undefined;
}

/** How the two readings of one document are called; the models differ, or the rules. */
export type ReadingNames = {
  heading: (r: LabReadingDto) => string;
  short: (r: LabReadingDto) => string;
  /** When nothing differs. */
  same: string;
  table: string;
};

export function ReadingResults({
  results,
  names: { heading, short, same, table },
  save,
}: {
  results: LabReadingDto[];
  names: ReadingNames;
  /** Absent where a reading is not kept as a case. */
  save?: { run: (reading: LabReadingDto) => void; label: (reading: LabReadingDto) => string };
}) {
  const rows = rowsOf(results);
  // Both sides may be the same model, with other rules.
  const keyOf = (r: LabReadingDto) => `${r.model}-${r.inUse}`;
  const readings = results.filter((r) => !r.error);
  const columns: DataTableColumn<Row>[] = [
    {
      key: 'field',
      header: 'Dato',
      minWidth: 180,
      rowHeader: true,
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-2 font-semibold">
          {row.label}
          {row.differs ? (
            <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
              Distinto
            </span>
          ) : null}
        </span>
      ),
    },
    ...readings.map(
      (reading): DataTableColumn<Row> => ({
        key: keyOf(reading),
        header: short(reading),
        minWidth: 200,
        cell: (row) => {
          const warning = warningIn(reading, row.field);
          return (
            <div className="whitespace-normal">
              {shownValue(reading, row.field)}
              {warning ? <span className="block text-sm font-medium text-status-warning">{warning}</span> : null}
            </div>
          );
        },
      }),
    ),
  ];
  return (
    <>
      <SetupSection id="resultado" title="Lo que leyó" hint={summary(results, rows, same)}>
        <ul className="grid gap-4 sm:grid-cols-2">
          {results.map((r) => (
            <li key={keyOf(r)} className="min-w-0 text-sm">
              <p className="font-semibold text-text-main [overflow-wrap:anywhere]">{heading(r)}</p>
              <p className="text-text-muted">{tookOf(r)}</p>
              {r.error ? (
                <p role="alert" className="font-medium text-status-danger">
                  {r.error}
                </p>
              ) : save ? (
                <button
                  type="button"
                  className={`${setupBtn} mt-2`}
                  aria-label={results.length > 1 ? save.label(r) : undefined}
                  onClick={() => save.run(r)}
                >
                  Guardar como caso
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {rows.length > 0 ? (
          <DataTable
            rows={rows}
            columns={columns}
            rowKey={(row) => row.field}
            ariaLabel={table}
            renderMobileCard={(row) => (
              <SetupRowCard
                dense
                title={row.differs ? `${row.label} · Distinto` : row.label}
                lines={readings.map((r) => {
                  const warning = warningIn(r, row.field);
                  return (
                    <React.Fragment key={keyOf(r)}>
                      {`${short(r)}: ${shownValue(r, row.field)}`}
                      {warning ? <span className="block font-medium text-status-warning">{warning}</span> : null}
                    </React.Fragment>
                  );
                })}
              />
            )}
          />
        ) : null}
      </SetupSection>
      {readings.length > 0 ? (
        <SetupSection id="renglones" title="Renglones">
          <div className="grid gap-6 sm:grid-cols-2">
            {readings.map((r) => (
              <div key={keyOf(r)} className="min-w-0">
                <h3 className="mb-1 text-sm font-semibold text-text-main [overflow-wrap:anywhere]">{heading(r)}</h3>
                <Lines lines={r.lines} currency={valueIn(r, 'currency')} />
              </div>
            ))}
          </div>
        </SetupSection>
      ) : null}
    </>
  );
}
