'use client';

import React, { useId, useState, useLayoutEffect } from 'react';
import { FolderInput, FilePlus } from 'lucide-react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { LabReadingDto } from '@vantegrate/api-types';
import {
  SetupColumns,
  SetupField,
  SetupPageHeader,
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
import { LabInstructionsEditor } from './LabInstructionsEditor';
import { LabInstructionsList } from './LabInstructionsList';
import { LabNewCase, type CaseSeed } from './LabNewCase';
import { AGENTS_HREF, LABORATORY_SETUP_SECTION, SETTINGS_HREF, TRY_ARCONTE } from './section';
import { CASES_HREF, INSTRUCTIONS_HREF, TESTS_HREF, testHref, useLabUrl, type LabView } from './useLabUrl';
import { LabTestCase } from './LabTestCase';
import { LabTest } from './LabTest';
import { LabTestsList } from './LabTestsList';
import { NewTestModal } from './NewTestModal';
import { PublishTest } from './publish';
import { ReadingResults } from './readings';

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
      setResults(await readDocument(file, { model, compare: compare && !sameModel }));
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
        hint={sameModel ? 'Elegí otro modelo para comparar.' : undefined}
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
            : null}
      </p>
    </SetupSection>
  );

  // The result goes under both columns: on a phone the model and «Leer» stay above it.
  return (
    <>
      <SetupColumns aside={aside}>
        <SetupSection id="documento" title="Documento" hint="No se guarda ni aparece en Arconte.">
          <FilePicker file={file} disabled={reading} onChange={choose} />
        </SetupSection>
      </SetupColumns>
      {results && file ? (
        <ReadingResults
          results={results}
          names={{
            heading: (r) => (r.inUse ? `${nameOf(r.model)}, el de hoy` : nameOf(r.model)),
            short: (r) => (r.inUse ? 'El de hoy' : 'A prueba'),
            same: 'Los dos leyeron lo mismo',
            table: 'Lo que leyó cada modelo',
          }}
          save={{
            run: (result) => onSave({ file, reading: result }),
            label: (r) => `Guardar como caso lo que leyó ${nameOf(r.model)}`,
          }}
        />
      ) : null}
    </>
  );
}

const TABS: { id: LabView; label: string }[] = [
  { id: 'probar', label: 'Probar' },
  { id: 'instrucciones', label: 'Instrucciones' },
  { id: 'casos', label: 'Casos' },
  { id: 'pruebas', label: 'Pruebas' },
];

/**
 * Setup → Laboratorio → Agentes → Lectura de facturas: a document read with any model, leaving no
 * trace in Arconte, the reading rules to try, and the cases and tests the agent is measured with.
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
  /** «Nueva prueba»; with what was picked in Casos or the version it was opened from. */
  const [starting, setStarting] = useState<{ caseIds?: string[]; instructionsId?: string } | null>(null);
  // Once shown it stays, so what was paid to read is still there after looking at the cases.
  const [tried, setTried] = useState(false);
  if (view === 'probar' && canRun && !tried) setTried(true);

  const review = view === 'casos' ? url.revisar : null;
  const one = view === 'casos' && !review ? caso : null;
  const test = view === 'pruebas' ? prueba : null;
  const invoice = test ? caso : null;
  const version = view === 'instrucciones' ? url.version : null;
  // What opens starts at its top: the page keeps the scroll of what was there before.
  const opened = review ?? one ?? invoice ?? test ?? version;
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
      {/* The editor of a version has its own head, with what can be done with it. */}
      {version && ready ? null : (
      <SetupPageHeader
        crumbs={crumbs}
        title={title}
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
                  <UploadButton onFiles={upload.start} />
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
          ) : ready && view === 'instrucciones' ? (
            <button
              type="button"
              className={setupBtnPrimary}
              onClick={() => {
                setNotice(null);
                url.openVersion('nueva');
              }}
            >
              Nueva versión
            </button>
          ) : ready && canRun && view === 'pruebas' && !test ? (
            <button type="button" className={setupBtnPrimary} onClick={() => setStarting({})}>
              Nueva prueba
            </button>
          ) : ready && grants.publish && test && !invoice ? (
            <PublishTest
              key={test}
              testId={test}
              onPublished={(done) => {
                setNotice(done);
                go('instrucciones');
              }}
            />
          ) : undefined
        }
      />
      )}
      {grants.error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {grants.error}
        </p>
      ) : null}
      {ready ? (
        <>
          {one || test || review || version ? null : (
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
          {view !== 'instrucciones' ? null : version ? (
            <LabInstructionsEditor
              key={version}
              id={version}
              used={used}
              canRun={canRun}
              crumbs={[...agentCrumbs, { label: 'Lectura de facturas', href: INSTRUCTIONS_HREF }, { label: 'Instrucciones' }]}
              notice={notice}
              onNotice={setNotice}
              onSaved={(id) => url.openVersion(id, true)}
              onTest={(instructionsId) => setStarting({ instructionsId })}
            />
          ) : (
            <div
              role="tabpanel"
              id={setupPanelId('lectura', 'instrucciones')}
              aria-labelledby={setupTabId('lectura', 'instrucciones')}
            >
              <LabInstructionsList
                canPublish={grants.publish}
                notice={notice}
                onNotice={setNotice}
                onOpen={(id) => {
                  setNotice(null);
                  url.openVersion(id);
                }}
                onOpenTest={(id) => go('pruebas', undefined, false, id)}
              />
            </div>
          )}
          {view !== 'pruebas' ? null : invoice ? (
            <LabTestCase testId={test!} caseId={invoice} />
          ) : test ? (
            <LabTest id={test} canRun={canRun} canPublish={grants.publish} onOpen={(id) => go('pruebas', id, false, test)} />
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
              instructionsId={starting.instructionsId}
              onClose={() => setStarting(null)}
              onOpen={(id) => {
                setStarting(null);
                go('pruebas', undefined, false, id);
              }}
              onCases={() => {
                setStarting(null);
                go('casos');
              }}
              onInstructions={() => {
                setStarting(null);
                go('instrucciones');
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
