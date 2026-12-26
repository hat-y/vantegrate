'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { ArconteDocumentLine, LabReadResponse, LabReadingDto, VantiosModelCatalogDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatMoney, formatNumber, formatSeconds, formatSize, isoToDmy } from '@/core/modules/arconte/lib/format';
import { AdminApiError, parseError } from '@/core/modules/vantios/setup/adminClient';
import { modelOption } from '@/core/modules/vantios/setup/ModelPicker';
import {
  SetupColumns,
  SetupField,
  SetupPageHeader,
  SetupRowCard,
  SetupSection,
  SwitchRow,
  setupBtn,
  setupBtnPrimary,
  setupInput,
} from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';
import { AGENTS_QUERY_KEY, fetchAgents } from './LabAgentsPage';
import { AGENTS_HREF, LABORATORY_SETUP_SECTION, SETTINGS_HREF, TRY_ARCONTE } from './section';

const ACCEPTED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
/** What Arconte takes per file. */
const MAX_BYTES = 4 * 1024 * 1024;
const AMOUNTS = ['netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount'];
const DATES = ['issueDate', 'dueDate', 'caeDueDate'];
const NOT_READ = 'No lo leyó';

async function fetchModels(): Promise<VantiosModelCatalogDto> {
  const res = await fetch('/api/setup/lab/models', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as VantiosModelCatalogDto;
}

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function readDocument(file: File, model: string, compare: boolean): Promise<LabReadingDto[]> {
  const res = await fetch('/api/setup/lab/arconte/read', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64: await base64Of(file), model, compare }),
  });
  if (!res.ok) throw await parseError(res);
  return ((await res.json()) as LabReadResponse).results;
}

function fileProblem(file: File): string | null {
  if (!ACCEPTED.includes(file.type)) return 'Subí un PDF o una imagen JPG, PNG o WebP.';
  if (file.size === 0) return 'El archivo está vacío.';
  if (file.size > MAX_BYTES) return 'El archivo pesa más de 4 MB. Subilo con menor resolución.';
  return null;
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
  if (AMOUNTS.includes(field)) return formatMoney(value, valueIn(reading, 'currency'));
  if (DATES.includes(field)) return isoToDmy(value);
  if (field === 'documentType') return DOCUMENT_TYPE_LABEL[value] ?? value;
  if (field === 'supplierForeign') return value === 'true' ? 'Sí' : 'No';
  return value;
}

/** Two readings, both with data: otherwise there is nothing to compare. */
const areComparable = (results: LabReadingDto[]) => results.length > 1 && results.every((r) => !r.error);

type Row = { field: string; label: string; differs: boolean };

/** Every datum somebody read: first what differs, then the order of the review screen. */
function rowsOf(results: LabReadingDto[]): Row[] {
  const comparable = areComparable(results);
  const rows = ARCONTE_FIELDS.filter(({ apiName }) => results.some((r) => valueIn(r, apiName) !== undefined)).map(
    ({ apiName, label }) => ({
      field: apiName,
      label: apiName === 'totalAmount' ? 'Total' : label,
      differs: comparable && new Set(results.map((r) => valueIn(r, apiName))).size > 1,
    }),
  );
  return [...rows.filter((r) => r.differs), ...rows.filter((r) => !r.differs)];
}

function DocumentPreview({ file, onFailed }: { file: File; onFailed: () => void }) {
  const shown = useRef<HTMLIFrameElement & HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (shown.current) shown.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return file.type === 'application/pdf' ? (
    <iframe
      ref={shown}
      title={`Documento ${file.name}`}
      className="h-96 w-full rounded-lg border border-border-subtle bg-surface-alt"
    />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element -- a local file, size unknown
    <img
      ref={shown}
      alt={`Documento ${file.name}`}
      onError={onFailed}
      className="mx-auto block max-h-96 rounded-lg border border-border-subtle bg-surface-alt object-contain"
    />
  );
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
  if (!areComparable(results)) return undefined;
  const differences = rows.filter((r) => r.differs).length;
  if (differences === 0) return 'Los dos leyeron lo mismo';
  return `${differences} ${differences === 1 ? 'dato distinto' : 'datos distintos'}`;
}

function Results({ results, nameOf }: { results: LabReadingDto[]; nameOf: (id: string) => string }) {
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
        cell: (row) => shownValue(reading, row.field),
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
              ) : null}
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
                lines={readings.map((r) => `${short(r)}: ${shownValue(r, row.field)}`)}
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

function TryForm({ used }: { used: string }) {
  const id = useId();
  const models = useQuery({ queryKey: ['setup', 'lab', 'models'], queryFn: fetchModels, retry: false });
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [model, setModel] = useState(used);
  const [compare, setCompare] = useState(true);
  const [reading, setReading] = useState(false);
  const [results, setResults] = useState<LabReadingDto[] | null>(null);
  const [failure, setFailure] = useState<{ text: string; settings: boolean } | null>(null);

  const catalogue = models.data?.models ?? [];
  const nameOf = (wanted: string) => catalogue.find((m) => m.id === wanted)?.name ?? wanted;
  const sameModel = model === used;
  /** A result belongs to the document and the models it was asked with. */
  const forget = () => {
    setResults(null);
    setFailure(null);
  };

  const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.files?.[0];
    if (!next) return;
    const problem = fileProblem(next);
    setFileError(problem);
    setFile(problem ? null : next);
    forget();
  };

  const run = async () => {
    if (!file || reading) return;
    forget();
    setReading(true);
    try {
      setResults(await readDocument(file, model, compare && !sameModel));
    } catch (err) {
      const code = err instanceof AdminApiError ? err.code : undefined;
      setFailure({
        text: userMessage(err, 'No se pudo leer el documento. Intentá de nuevo.'),
        settings: code === 'LAB_CAP_REACHED' || code === 'LAB_KEY_UNAVAILABLE',
      });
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
          <label
            className={`${setupBtn} relative inline-flex cursor-pointer has-[:disabled]:cursor-not-allowed has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary`}
          >
            {file ? 'Elegir otro documento' : 'Elegir documento'}
            <input
              type="file"
              aria-label={file ? 'Elegir otro documento' : 'Elegir documento'}
              accept={ACCEPTED.join(',')}
              disabled={reading}
              onChange={choose}
              // The same file can be chosen again after a refusal.
              onClick={(e) => {
                e.currentTarget.value = '';
              }}
              className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
          </label>
          {fileError ? (
            <p role="alert" className="text-sm font-medium text-status-danger">
              {fileError}
            </p>
          ) : null}
          {file ? (
            <>
              <p className="text-sm text-text-muted [overflow-wrap:anywhere]">{`${file.name} · ${formatSize(file.size)}`}</p>
              <DocumentPreview
                file={file}
                onFailed={() => {
                  setFile(null);
                  setFileError('No se pudo abrir la imagen. Probá con otro archivo.');
                }}
              />
            </>
          ) : (
            <p className="text-sm text-text-muted">PDF, JPG, PNG o WebP, hasta 4 MB.</p>
          )}
        </SetupSection>
      </SetupColumns>
      {results ? <Results results={results} nameOf={nameOf} /> : null}
    </>
  );
}

/** Setup → Laboratorio → Agentes → Lectura de facturas: a document read with any model, leaving no trace in Arconte. */
export function LabTryArcontePage() {
  const agents = useQuery({ queryKey: AGENTS_QUERY_KEY, queryFn: fetchAgents, retry: false });
  const agent = agents.data?.find(({ key }) => key === TRY_ARCONTE);
  const used = agent?.models[0]?.model;
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: LABORATORY_SETUP_SECTION.LABEL },
          { label: 'Agentes', href: AGENTS_HREF },
          { label: 'Lectura de facturas' },
        ]}
        title="Lectura de facturas"
        description="Probá qué lee cada modelo en un documento, cuánto cuesta y cuánto tarda."
      />
      {used ? (
        <TryForm used={used} />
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
