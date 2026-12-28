'use client';

import React, { useId, useState, useLayoutEffect } from 'react';
import { FolderInput, FilePlus } from 'lucide-react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { LabReadingDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { formatSeconds } from '@/core/modules/arconte/lib/format';
import {
  SetupColumns,
  SetupField,
  SetupPageHeader,
  SetupRowCard,
  SetupRowMenu,
  SetupSection,
  SetupTabs,
  SwitchRow,
  setupBtn,
  setupBtnPrimary,
  setupPanelId,
  setupTabId,
  useUnsavedChangesGuard,
} from '@/core/setup/components/ui';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';
import { MODELS_KEY, models as labModels, readDocument, readFailure, type ReadFailure } from './api';
import { FilePicker } from './document';
import { FromDocumentsModal } from './FromDocumentsModal';
import { useLabGrants } from './grants';
import { LabReview } from './LabReview';
import { UploadButton, UploadStatus, useDropped, useUpload } from './LabUpload';
import { modelChoice, ModelSearch } from './ModelSearch';
import { AGENTS_QUERY_KEY, fetchAgents } from './LabAgentsPage';
import { LabCase } from './LabCase';
import { LabCasesList } from './LabCasesList';
import { Lines } from './Lines';
import { LabNewCase, type CaseSeed } from './LabNewCase';
import { AGENTS_HREF, LABORATORY_SETUP_SECTION, SETTINGS_HREF, TRY_ARCONTE } from './section';
import { CASES_HREF, TESTS_HREF, testHref, useLabUrl, type LabView } from './useLabUrl';
import { LabTestCase } from './LabTestCase';
import { LabTest } from './LabTest';
import { LabTestsList } from './LabTestsList';
import { NewTestModal } from './NewTestModal';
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
                <Lines lines={r.lines} currency={valueIn(r, 'currency')} />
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
  const models = useQuery({ queryKey: MODELS_KEY, queryFn: labModels, retry: false });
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
          <ModelSearch
            {...aria}
            value={model}
            disabled={reading}
            choices={[
              modelChoice(used, catalogue, 'El de hoy'),
              ...catalogue.filter((m) => m.id !== used).map((m) => modelChoice(m.id, catalogue)),
            ]}
            onChange={(next) => {
              setModel(next);
              forget();
            }}
          />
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

const TABS: { id: LabView; label: string }[] = [
  { id: 'probar', label: 'Probar' },
  { id: 'casos', label: 'Casos' },
  { id: 'pruebas', label: 'Pruebas' },
];

/**
 * Setup → Laboratorio → Agentes → Lectura de facturas: a document read with any model, leaving no
 * trace in Arconte, and the cases the agent is measured with.
 */
export function LabTryArcontePage() {
  const agents = useQuery({ queryKey: AGENTS_QUERY_KEY, queryFn: fetchAgents, retry: false });
  const agent = agents.data?.find(({ key }) => key === TRY_ARCONTE);
  const used = agent?.models[0]?.model;
  const url = useLabUrl();
  const { caso, prueba, go } = url;
  const grants = useLabGrants();
  const canRun = grants.run;
  // Without the grant to run there is nothing to try: the page starts at the cases.
  const view: LabView = !canRun && url.view === 'probar' ? 'casos' : url.view;
  const upload = useUpload();
  const leaving = useUnsavedChangesGuard(upload.state.running);
  const [seed, setSeed] = useState<CaseSeed | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bringing, setBringing] = useState(false);
  /** «Nueva prueba»; with `caseIds` when opened from the ones picked in Casos. */
  const [starting, setStarting] = useState<{ caseIds?: string[] } | null>(null);
  // Once shown it stays, so what was paid to read is still there after looking at the cases.
  const [tried, setTried] = useState(false);
  if (view === 'probar' && canRun && !tried) setTried(true);

  const review = view === 'casos' ? url.revisar : null;
  const one = view === 'casos' && !review ? caso : null;
  const test = view === 'pruebas' ? prueba : null;
  const invoice = test ? caso : null;
  // What opens starts at its top: the page keeps the scroll of what was there before.
  const opened = review ?? one ?? invoice ?? test;
  useLayoutEffect(() => {
    if (opened) document.documentElement.scrollTop = 0;
  }, [opened]);
  const toList = (message: string | null) => {
    setSeed(null);
    setNotice(message);
    go('casos', undefined, true);
  };
  const openReview = (id: string, replace = false) => go('casos', undefined, replace, undefined, id);
  const inList = view === 'casos' && !one && !review;
  const ready = !!used && !grants.loading;
  useDropped(ready && inList && canRun, upload.start);
  const newCase = (from: CaseSeed | null) => {
    setSeed(from);
    setNotice(null);
    go('casos', 'nuevo');
  };

  const agentCrumbs = [
    { label: 'Configuración', href: '/setup' },
    { label: LABORATORY_SETUP_SECTION.LABEL },
    { label: 'Agentes', href: AGENTS_HREF },
  ];
  const backTo = one || review ? CASES_HREF : test ? TESTS_HREF : undefined;
  const crumbs = [...agentCrumbs, { label: 'Lectura de facturas', ...(backTo ? { href: backTo } : {}) }];
  if (one) crumbs.push({ label: 'Caso' });
  if (review) crumbs.push({ label: 'Por revisar' });
  if (test) crumbs.push({ label: 'Prueba', ...(invoice ? { href: testHref(test) } : {}) });
  if (invoice) crumbs.push({ label: 'Factura' });
  const title = review
    ? 'Por revisar'
    : one === 'nuevo'
      ? 'Nuevo caso'
      : one
        ? 'Caso'
        : invoice
          ? 'Factura'
          : test
            ? 'Prueba'
            : 'Lectura de facturas';
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={crumbs}
        title={title}
        description={view === 'probar' ? 'Probá qué lee cada modelo en un documento, cuánto cuesta y cuánto tarda.' : undefined}
        actions={
          ready && inList ? (
            <>
              {/* On a phone the two ways of adding one by one go into «···», so that uploading stands out. */}
              <span className={canRun ? 'contents max-sm:hidden' : 'contents'}>
                <button type="button" className={setupBtn} onClick={() => setBringing(true)}>
                  Desde Arconte
                </button>
                <button type="button" className={canRun ? setupBtn : setupBtnPrimary} onClick={() => newCase(null)}>
                  Nuevo caso
                </button>
              </span>
              {canRun ? (
                <>
                  <UploadButton disabled={upload.state.running} onFiles={upload.start} />
                  <span className="sm:hidden">
                    <SetupRowMenu
                      label="Casos"
                      items={[
                        { label: 'Nuevo caso', icon: FilePlus, onSelect: () => newCase(null) },
                        { label: 'Desde Arconte', icon: FolderInput, onSelect: () => setBringing(true) },
                      ]}
                    />
                  </span>
                </>
              ) : null}
            </>
          ) : ready && canRun && view === 'pruebas' && !test ? (
            <button type="button" className={setupBtnPrimary} onClick={() => setStarting({})}>
              Nueva prueba
            </button>
          ) : undefined
        }
      />
      {grants.error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {grants.error}
        </p>
      ) : null}
      {ready ? (
        <>
          {one || test || review ? null : (
            <SetupTabs
              label="Lectura de facturas"
              prefix="lectura"
              tabs={TABS.filter((tab) => canRun || tab.id !== 'probar')}
              value={view}
              onChange={(next) => {
                setNotice(null);
                go(next);
              }}
            />
          )}
          {tried && canRun ? (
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
          {view !== 'pruebas' ? null : invoice ? (
            <LabTestCase testId={test!} caseId={invoice} />
          ) : test ? (
            <LabTest id={test} canRun={canRun} onOpen={(id) => go('pruebas', id, false, test)} />
          ) : (
            <div
              role="tabpanel"
              id={setupPanelId('lectura', 'pruebas')}
              aria-labelledby={setupTabId('lectura', 'pruebas')}
            >
              <LabTestsList onOpen={(id) => go('pruebas', undefined, false, id)} />
            </div>
          )}
          {starting ? (
            <NewTestModal
              used={used}
              caseIds={starting.caseIds}
              onClose={() => setStarting(null)}
              onOpen={(id) => {
                setStarting(null);
                go('pruebas', undefined, false, id);
              }}
              onCases={() => {
                setStarting(null);
                go('casos');
              }}
            />
          ) : null}
          {view !== 'casos' ? null : review ? (
            <>
              {notice ? (
                <p role="status" className="text-sm text-text-main">
                  {notice}
                </p>
              ) : null}
              <LabReview
                key={review}
                id={review}
                canRun={canRun}
                onLeave={(next, message) => {
                  setNotice(message);
                  if (next) openReview(next, true);
                  else go('casos', undefined, true);
                }}
              />
            </>
          ) : one === 'nuevo' ? (
            <LabNewCase model={used} seed={seed} canRun={canRun} onSaved={toList} />
          ) : one ? (
            <LabCase id={one} onDeleted={() => toList('Caso eliminado.')} />
          ) : (
            <div
              role="tabpanel"
              id={setupPanelId('lectura', 'casos')}
              aria-labelledby={setupTabId('lectura', 'casos')}
              className="space-y-3"
            >
              <UploadStatus upload={upload.state} onRetry={upload.retry} />
              {canRun ? (
                <p className="text-sm text-text-muted">
                  Hasta 50 a la vez, PDF o foto de 4 MB como mucho.
                  <span className="max-sm:hidden"> También podés arrastrarlas a esta pantalla.</span>
                </p>
              ) : null}
              <LabCasesList
                notice={notice}
                onNotice={setNotice}
                onOpen={(id) => go('casos', id)}
                onReview={(id) => {
                  setNotice(null);
                  openReview(id);
                }}
                onTry={canRun ? (caseIds) => setStarting({ caseIds }) : undefined}
              />
            </div>
          )}
          {bringing ? <FromDocumentsModal onClose={() => setBringing(false)} /> : null}
          <ConfirmDialog
            open={leaving.pendingHref !== null}
            onClose={leaving.stay}
            onCancel={leaving.stay}
            onConfirm={leaving.leave}
            title="¿Salir mientras se sube?"
            description="Las facturas que faltan no se van a subir."
            message={null}
            confirmLabel="Salir"
            cancelLabel="Seguir subiendo"
            destructive
          />
        </>
      ) : agents.isError ? (
        <LoadFailure
          message="No se pudo cargar el agente."
          busy={agents.isFetching}
          onRetry={() => void agents.refetch()}
        />
      ) : agents.data && !used ? (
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
