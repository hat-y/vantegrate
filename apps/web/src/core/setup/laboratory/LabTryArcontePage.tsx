'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { ArconteDocumentLine, LabReadingDto, VantiosModelCatalogDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { formatMoney, formatNumber, formatSeconds } from '@/core/modules/arconte/lib/format';
import { parseError } from '@/core/modules/vantios/setup/adminClient';
import { modelOption } from '@/core/modules/vantios/setup/ModelPicker';
import {
  SetupColumns,
  SetupField,
  SetupPageHeader,
  SetupRowCard,
  SetupSection,
  SetupTabs,
  SwitchRow,
  setupBtn,
  setupBtnPrimary,
  setupInput,
  setupPanelId,
  setupTabId,
} from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';
import { readDocument, readFailure, type ReadFailure } from './api';
import { FilePicker } from './document';
import { FromDocumentsModal } from './FromDocumentsModal';
import { AGENTS_QUERY_KEY, fetchAgents } from './LabAgentsPage';
import { LabCase } from './LabCase';
import { LabCasesList } from './LabCasesList';
import { LabNewCase, type CaseSeed } from './LabNewCase';
import { AGENTS_HREF, LABORATORY_SETUP_SECTION, SETTINGS_HREF, TRY_ARCONTE } from './section';
import { CASES_HREF, useLabUrl } from './useLabUrl';
import { fieldLabel, formatValue, warningOf } from './values';

const NOT_READ = 'No lo leyó';

async function fetchModels(): Promise<VantiosModelCatalogDto> {
  const res = await fetch('/api/setup/lab/models', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as VantiosModelCatalogDto;
}

/** Micro-USD with four decimals: a reading costs fractions of a cent. */
function costOf({ costMicroUsd }: LabReadingDto): string {
  if (costMicroUsd === undefined || costMicroUsd === null) return 'Sin costo informado';
  if (costMicroUsd > 0 && costMicroUsd < 100) return 'Menos de US$ 0,0001';
  const units = Math.round(costMicroUsd / 100);
  return `US$ ${formatNumber(Math.floor(units / 10_000), 0, 0)},${String(units % 10_000).padStart(4, '0')}`;
}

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

/** The rest of what a line says: two lines can differ only in this. */
const lineDetail = (line: ArconteDocumentLine, currency: string | undefined) =>
  [
    line.code,
    line.unit,
    line.unitPrice ? `${formatMoney(line.unitPrice, currency)} cada uno` : null,
    line.vatRate ? `IVA ${formatNumber(line.vatRate, 0, 2)} %` : null,
  ]
    .filter(Boolean)
    .join(' · ');

function Lines({ reading }: { reading: LabReadingDto }) {
  if (reading.lines.length === 0) return <p className="text-sm text-text-muted">No leyó renglones.</p>;
  return (
    <ul className="divide-y divide-border-subtle text-sm">
      {reading.lines.map((line) => (
        <li key={line.lineNumber} className="flex items-baseline justify-between gap-4 py-2">
          <span className="min-w-0 break-words text-text-main">
            {line.quantity ? `${formatNumber(line.quantity, 0, 4)} × ` : ''}
            {line.description ?? 'Sin descripción'}
            {lineDetail(line, valueIn(reading, 'currency')) ? (
              <span className="block text-text-muted">{lineDetail(line, valueIn(reading, 'currency'))}</span>
            ) : null}
          </span>
          <span className="shrink-0 tabular-nums text-text-main">
            {line.amount ? formatMoney(line.amount, valueIn(reading, 'currency')) : NOT_READ}
          </span>
        </li>
      ))}
    </ul>
  );
}

function summary(results: LabReadingDto[], rows: Row[]): string | undefined {
  const differences = rows.filter((r) => r.differs).length;
  const warned = rows.filter((r) => r.warned).length;
  const compared =
    differences === 0
      ? 'Los dos leyeron lo mismo'
      : `${differences} ${differences === 1 ? 'dato distinto' : 'datos distintos'}`;
  const parts = [
    areComparable(results) ? compared : null,
    warned > 0 ? `${warned} ${warned === 1 ? 'dato' : 'datos'} para revisar` : null,
  ];
  return parts.filter(Boolean).join(' · ') || undefined;
}

function Results({
  results,
  nameOf,
  onSave,
}: {
  results: LabReadingDto[];
  nameOf: (id: string) => string;
  onSave: (reading: LabReadingDto) => void;
}) {
  const rows = rowsOf(results);
  const heading = (r: LabReadingDto) => (r.inUse ? `${nameOf(r.model)}, el de hoy` : nameOf(r.model));
  const short = (r: LabReadingDto) => (r.inUse ? 'El de hoy' : 'A prueba');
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
        key: reading.model,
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
      <SetupSection id="resultado" title="Lo que leyó" hint={summary(results, rows)}>
        <ul className="grid gap-4 sm:grid-cols-2">
          {results.map((r) => (
            <li key={r.model} className="min-w-0 text-sm">
              <p className="font-semibold text-text-main [overflow-wrap:anywhere]">{heading(r)}</p>
              <p className="text-text-muted">{tookOf(r)}</p>
              {r.error ? (
                <p role="alert" className="font-medium text-status-danger">
                  {r.error}
                </p>
              ) : (
                <button
                  type="button"
                  className={`${setupBtn} mt-2`}
                  aria-label={results.length > 1 ? `Guardar como caso lo que leyó ${nameOf(r.model)}` : undefined}
                  onClick={() => onSave(r)}
                >
                  Guardar como caso
                </button>
              )}
            </li>
          ))}
        </ul>
        {rows.length > 0 ? (
          <DataTable
            rows={rows}
            columns={columns}
            rowKey={(row) => row.field}
            ariaLabel="Lo que leyó cada modelo"
            renderMobileCard={(row) => (
              <SetupRowCard
                dense
                title={row.differs ? `${row.label} · Distinto` : row.label}
                lines={readings.map((r) => {
                  const warning = warningIn(r, row.field);
                  return (
                    <React.Fragment key={r.model}>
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
              <div key={r.model} className="min-w-0">
                <h3 className="mb-1 text-sm font-semibold text-text-main [overflow-wrap:anywhere]">{heading(r)}</h3>
                <Lines reading={r} />
              </div>
            ))}
          </div>
        </SetupSection>
      ) : null}
    </>
  );
}

function TryForm({ used, onSave }: { used: string; onSave: (seed: CaseSeed) => void }) {
  const id = useId();
  const models = useQuery({ queryKey: ['setup', 'lab', 'models'], queryFn: fetchModels, retry: false });
  const [file, setFile] = useState<File | null>(null);
  const [model, setModel] = useState(used);
  const [compare, setCompare] = useState(true);
  const [reading, setReading] = useState(false);
  const [results, setResults] = useState<LabReadingDto[] | null>(null);
  const [failure, setFailure] = useState<ReadFailure | null>(null);

  const catalogue = models.data?.models ?? [];
  const nameOf = (wanted: string) => catalogue.find((m) => m.id === wanted)?.name ?? wanted;
  const sameModel = model === used;
  /** A result belongs to the document and the models it was asked with. */
  const forget = () => {
    setResults(null);
    setFailure(null);
  };

  const choose = (next: File | null) => {
    setFile(next);
    forget();
  };

  const run = async () => {
    if (!file || reading) return;
    forget();
    setReading(true);
    try {
      setResults(await readDocument(file, model, compare && !sameModel));
    } catch (err) {
      setFailure(readFailure(err));
    } finally {
      setReading(false);
    }
  };

  const aside = (
    <SetupSection id="con-que" title="Con qué probás">
      <SetupField id={`${id}-model`} label="Modelo">
        {(aria) => (
          <select
            {...aria}
            className={setupInput}
            value={model}
            disabled={reading}
            onChange={(e) => {
              setModel(e.target.value);
              forget();
            }}
          >
            <option value={used}>{`${nameOf(used)}, el de hoy`}</option>
            {catalogue
              .filter((m) => m.id !== used)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {modelOption(m)}
                </option>
              ))}
          </select>
        )}
      </SetupField>
      {models.isError ? (
        <LoadFailure
          message="No se pudo cargar la lista de modelos."
          busy={models.isFetching}
          onRetry={() => void models.refetch()}
        />
      ) : null}
      <SwitchRow
        id={`${id}-compare`}
        label="Comparar con el de hoy"
        hint={sameModel ? 'Elegí otro modelo para comparar.' : 'Lee el documento con los dos.'}
        checked={compare && !sameModel}
        disabled={reading || sameModel}
        onChange={(next) => {
          setCompare(next);
          forget();
        }}
      />
      <button
        type="button"
        className={`${setupBtnPrimary} w-full`}
        disabled={!file || reading}
        aria-busy={reading}
        onClick={() => void run()}
      >
        {reading ? 'Leyendo…' : 'Leer'}
      </button>
      {failure ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {failure.text}{' '}
          {failure.settings ? (
            <Link href={SETTINGS_HREF} className="font-semibold text-primary underline underline-offset-4">
              Ir a Ajustes
            </Link>
          ) : null}
        </p>
      ) : null}
      <p role="status" className="text-sm text-text-muted">
        {reading
          ? 'Puede tardar hasta dos minutos.'
          : results
            ? 'Listo: el resultado está abajo.'
            : 'Se paga del tope del Laboratorio, no del de la empresa.'}
      </p>
    </SetupSection>
  );

  // The result goes under both columns: on a phone the model and «Leer» stay above it.
  return (
    <>
      <SetupColumns aside={aside}>
        <SetupSection id="documento" title="Documento" hint="Elegí uno para ver qué lee. No se guarda ni aparece en Arconte.">
          <FilePicker file={file} disabled={reading} onChange={choose} />
        </SetupSection>
      </SetupColumns>
      {results && file ? (
        <Results results={results} nameOf={nameOf} onSave={(result) => onSave({ file, reading: result })} />
      ) : null}
    </>
  );
}

type View = 'probar' | 'casos';
const TABS: { id: View; label: string }[] = [
  { id: 'probar', label: 'Probar' },
  { id: 'casos', label: 'Casos' },
];

/**
 * Setup → Laboratorio → Agentes → Lectura de facturas: a document read with any model, leaving no
 * trace in Arconte, and the cases the agent is measured with.
 */
export function LabTryArcontePage() {
  const agents = useQuery({ queryKey: AGENTS_QUERY_KEY, queryFn: fetchAgents, retry: false });
  const agent = agents.data?.find(({ key }) => key === TRY_ARCONTE);
  const used = agent?.models[0]?.model;
  const { view, caso, go } = useLabUrl();
  const [seed, setSeed] = useState<CaseSeed | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bringing, setBringing] = useState(false);
  // Once shown it stays, so what was paid to read is still there after looking at the cases.
  const [tried, setTried] = useState(false);
  if (view === 'probar' && !tried) setTried(true);

  const one = view === 'casos' ? caso : null;
  const toList = (message: string | null) => {
    setSeed(null);
    setNotice(message);
    go('casos', undefined, true);
  };
  const newCase = (from: CaseSeed | null) => {
    setSeed(from);
    setNotice(null);
    go('casos', 'nuevo');
  };

  const crumbs = [
    { label: 'Configuración', href: '/setup' },
    { label: LABORATORY_SETUP_SECTION.LABEL },
    { label: 'Agentes', href: AGENTS_HREF },
    { label: 'Lectura de facturas', ...(one ? { href: CASES_HREF } : {}) },
  ];
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={one ? [...crumbs, { label: 'Caso' }] : crumbs}
        title={one === 'nuevo' ? 'Nuevo caso' : one ? 'Caso' : 'Lectura de facturas'}
        description={one || view === 'casos' ? undefined : 'Probá qué lee cada modelo en un documento, cuánto cuesta y cuánto tarda.'}
        actions={
          used && view === 'casos' && !one ? (
            <>
              <button type="button" className={setupBtn} onClick={() => setBringing(true)}>
                Desde Arconte
              </button>
              <button type="button" className={setupBtnPrimary} onClick={() => newCase(null)}>
                Nuevo caso
              </button>
            </>
          ) : undefined
        }
      />
      {used ? (
        <>
          {one ? null : (
            <SetupTabs
              label="Lectura de facturas"
              prefix="lectura"
              tabs={TABS}
              value={view}
              onChange={(next) => {
                setNotice(null);
                go(next);
              }}
            />
          )}
          {tried ? (
            <div
              role="tabpanel"
              id={setupPanelId('lectura', 'probar')}
              aria-labelledby={setupTabId('lectura', 'probar')}
              hidden={view !== 'probar'}
              className="space-y-5"
            >
              <TryForm used={used} onSave={newCase} />
            </div>
          ) : null}
          {view !== 'casos' ? null : one === 'nuevo' ? (
            <LabNewCase model={used} seed={seed} onSaved={toList} />
          ) : one ? (
            <LabCase id={one} onDeleted={() => toList('Caso eliminado.')} />
          ) : (
            <div
              role="tabpanel"
              id={setupPanelId('lectura', 'casos')}
              aria-labelledby={setupTabId('lectura', 'casos')}
            >
              <LabCasesList notice={notice} onNotice={setNotice} onOpen={(id) => go('casos', id)} />
            </div>
          )}
          {bringing ? <FromDocumentsModal onClose={() => setBringing(false)} /> : null}
        </>
      ) : agents.isError ? (
        <LoadFailure
          message="No se pudo cargar el agente."
          busy={agents.isFetching}
          onRetry={() => void agents.refetch()}
        />
      ) : agents.data ? (
        <p data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          Esta empresa no tiene contratado Arconte.
        </p>
      ) : (
        <div aria-busy="true" className="min-h-dvh rounded-xl bg-surface-alt p-5">
          <p className="text-sm text-text-muted">Cargando…</p>
        </div>
      )}
    </div>
  );
}
