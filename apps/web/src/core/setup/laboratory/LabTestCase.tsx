'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  ArconteDocumentLine,
  ArconteReadField,
  LabTestCaseDetailDto,
  LabTestCaseDto,
  LabTrialDto,
} from '@vantegrate/api-types';
import DataTable from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { SetupRowCard, SetupSection } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';
import { cases, fileUrl, TESTS_KEY, tests } from './api';
import { DocumentView } from './document';
import { Lines } from './Lines';
import { useModelName } from './useModelName';
import { formatValue, labelOf, NOT_READ, voucherOf } from './values';

/** `DataTable` cuts what does not fit; a datum is read whole. */
const WHOLE = 'block whitespace-normal! [overflow-wrap:anywhere]';

/** Past these, a reading is a confirmation. */
const ROUNDS = 3;

const valueOf = (fields: ArconteReadField[], field: string) => fields.find((f) => f.field === field)?.value;

/** A reading that came: one that failed or has not ended says nothing about any datum. */
const came = (t: LabTrialDto) => !t.error && typeof t.passed === 'boolean';

/** One of the models that read the case: the one in use, or one tried. */
type Version = { key: string; label: string; has: (t: LabTrialDto) => boolean };

/** The one in use first, then the models tried in the order of the result. */
function useVersions(c: LabTestCaseDto, trials: LabTrialDto[], instructions: boolean): Version[] {
  const nameOf = useModelName();
  const used = trials.find((t) => !t.tried)?.model;
  const several = c.models.length > 1;
  return [
    { key: 'used', label: instructions ? 'Las de hoy' : 'El de hoy', has: (t) => !t.tried },
    ...(several
      ? c.models.map(({ model }) => ({
          key: model,
          label: model === used ? `${nameOf(model)}, para comprobar` : nameOf(model),
          has: (t: LabTrialDto) => t.tried && t.model === model,
        }))
      : [{ key: 'tried', label: 'A prueba', has: (t: LabTrialDto) => t.tried }]),
  ];
}

type Row = { field: string; failed: boolean };

/** Every datum that was expected or read, but the lines; first the ones some reading failed. */
function rowsOf(expected: ArconteReadField[], trials: LabTrialDto[]): Row[] {
  const rows = ARCONTE_FIELDS.filter(
    ({ apiName }) =>
      apiName !== 'lines' &&
      (valueOf(expected, apiName) !== undefined || trials.some((t) => valueOf(t.fields, apiName) !== undefined)),
  ).map(({ apiName }) => ({ field: apiName, failed: trials.some((t) => t.failed.includes(apiName)) }));
  return [...rows.filter((r) => r.failed), ...rows.filter((r) => !r.failed)];
}

/** What the readings of one version said, each different answer once. */
function answersOf(trials: LabTrialDto[], field: string, shown: (value: string | undefined) => string) {
  const answers = new Map<string, { text: string; wrong: boolean; times: number }>();
  for (const t of trials) {
    const text = shown(valueOf(t.fields, field));
    const wrong = t.failed.includes(field);
    const key = JSON.stringify([text, wrong]);
    const known = answers.get(key);
    if (known) known.times += 1;
    else answers.set(key, { text, wrong, times: 1 });
  }
  return [...answers.values()];
}

function Compared({
  label,
  detail,
  trials,
  versions,
  onlyFailed,
}: {
  label: string;
  detail: LabTestCaseDetailDto;
  trials: LabTrialDto[];
  versions: Version[];
  onlyFailed?: boolean;
}) {
  const read = trials.filter(came);
  const currency = valueOf(detail.expected, 'currency');
  const show = (field: string, absent: string) => (value: string | undefined) =>
    value === undefined ? absent : formatValue(field, value, currency);
  const expected = (row: Row) => show(row.field, 'No lo trae')(valueOf(detail.expected, row.field));
  const answered = (version: Version, row: Row) => {
    const mine = read.filter(version.has);
    if (mine.length === 0) return '—';
    const answers = answersOf(mine, row.field, show(row.field, NOT_READ));
    return (
      <div className="whitespace-normal">
        {answers.map((a) => (
          <span
            key={`${a.text}-${a.wrong}`}
            className={`${answers.length > 1 ? 'block' : ''} [overflow-wrap:anywhere] ${a.wrong ? 'font-semibold text-status-danger' : ''}`}
          >
            {a.text}
            {a.wrong ? ' · mal' : ''}
            {answers.length > 1 ? ` (${a.times} de ${mine.length})` : ''}
          </span>
        ))}
      </div>
    );
  };
  return (
    <DataTable
      rows={rowsOf(detail.expected, read).filter((row) => row.failed || !onlyFailed)}
      rowKey={(row) => row.field}
      ariaLabel={label}
      columns={[
        { key: 'field', header: 'Dato', minWidth: versions.length > 2 ? 130 : 160, rowHeader: true, cell: (row) => <span className={WHOLE}>{labelOf(row.field)}</span> },
        { key: 'expected', header: 'Tenía que decir', headerNode: <span className={WHOLE}>Tenía que decir</span>, minWidth: versions.length > 2 ? 130 : 160, cell: (row) => <span className={WHOLE}>{expected(row)}</span> },
        ...versions.map((v) => ({
          key: v.key,
          header: v.label,
          headerNode: <span className="block whitespace-normal! [overflow-wrap:anywhere]">{v.label}</span>,
          minWidth: versions.length > 2 ? 120 : 180,
          cell: (row: Row) => answered(v, row),
        })),
      ]}
      renderMobileCard={(row) => (
        <SetupRowCard
          dense
          title={labelOf(row.field)}
          lines={[
            `Tenía que decir: ${expected(row)}`,
            ...versions.map((v) => (
              <div key={v.key} className="[&>div]:inline">
                {v.label}: {answered(v, row)}
              </div>
            )),
          ]}
        />
      )}
    />
  );
}

/** The different sets of lines a version read in the three rounds. */
function linesRead(trials: LabTrialDto[]): ArconteDocumentLine[][] {
  return [...new Map(trials.map((t) => [JSON.stringify(t.lines), t.lines])).values()];
}

function LineSets({
  detail,
  trials,
  versions,
  instructions,
}: {
  detail: LabTestCaseDetailDto;
  trials: LabTrialDto[];
  versions: Version[];
  instructions: boolean;
}) {
  const currency = valueOf(detail.expected, 'currency');
  const sets = [
    { title: 'Tenían que decir', all: [detail.expectedLines] },
    ...versions.map((v) => ({ title: v.label, all: linesRead(trials.filter(v.has)) })),
  ];
  if (sets.every((s) => s.all.every((lines) => lines.length === 0))) return null;
  return (
    <SetupSection id="renglones" title="Renglones">
      <div className="grid gap-6 @[960px]/workspace:grid-cols-3">
        {sets.map((set) => (
          <div key={set.title} className="min-w-0 space-y-2">
            <h3 className="text-sm font-semibold text-text-main">{set.title}</h3>
            {set.all.map((lines, index) => (
              <div key={index}>
                {set.all.length > 1 ? (
                  // «Versión» is a version of the instructions in their tests.
                  <p className="text-sm text-text-muted">{`${instructions ? 'Respuesta' : 'Versión'} ${index + 1}`}</p>
                ) : null}
                <Lines lines={lines} currency={currency} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </SetupSection>
  );
}

/** The readings with nothing to compare, and why. */
function NotRead({ trials, versions }: { trials: LabTrialDto[]; versions: Version[] }) {
  const missing = trials.filter((t) => !came(t));
  if (missing.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-status-danger">
      {missing.map((t) => (
        <li key={`${t.tried}-${t.model}-${t.number}`}>
          {`${versions.find((v) => v.has(t))?.label}, lectura ${t.number}: ${t.error ?? 'Sin leer.'}`}
        </li>
      ))}
    </ul>
  );
}

/** What failed in the ten further readings; the rest was as expected. */
function Confirmations({
  detail,
  trials,
  versions,
}: {
  detail: LabTestCaseDetailDto;
  trials: LabTrialDto[];
  versions: Version[];
}) {
  const failed = new Set(trials.filter(came).flatMap((t) => t.failed));
  const label = 'Lecturas de confirmación';
  return (
    <SetupSection id="confirmacion" title={label}>
      {trials.length > 0 && trials.every((t) => came(t) && t.passed) ? (
        <p className="text-sm text-text-main">El error no se repitió.</p>
      ) : null}
      {[...failed].some((field) => field !== 'lines') ? (
        <Compared label={label} detail={detail} trials={trials} versions={versions} onlyFailed />
      ) : null}
      {versions.map((v) => {
        const read = trials.filter((t) => came(t) && v.has(t));
        const wrong = read.filter((t) => t.failed.includes('lines')).length;
        return wrong > 0 ? (
          <p key={v.key} className="text-sm text-text-main">
            {`${v.label}: renglones mal en ${wrong} de ${read.length} lecturas.`}
          </p>
        ) : null;
      })}
      <NotRead trials={trials} versions={versions} />
    </SetupSection>
  );
}

/** The stored copy of the document, when the case still exists. */
function Document({ caseId }: { caseId: string }) {
  // Not the key of the page of the case: that one must never be answered from the cache.
  const found = useQuery({
    queryKey: [...TESTS_KEY, 'document', caseId],
    queryFn: () => cases.get(caseId),
    retry: false,
  });
  if (!found.data) return null;
  return (
    <SetupSection id="documento" title="Documento">
      <DocumentView
        src={fileUrl(caseId)}
        pdf={found.data.contentType === 'application/pdf'}
        name={found.data.summary.fileName}
      />
    </SetupSection>
  );
}

export function LabTestCase({ testId, caseId }: { testId: string; caseId: string }) {
  const query = useQuery({
    queryKey: [...TESTS_KEY, testId, caseId],
    queryFn: () => tests.invoice(testId, caseId),
    retry: false,
  });
  // The test says whether what is compared are models or instructions.
  const test = useQuery({ queryKey: [...TESTS_KEY, testId], queryFn: () => tests.get(testId), retry: false });
  const detail = query.data;
  if (!detail || !test.data) {
    const error = query.error ?? test.error;
    return error ? (
      <LoadFailure
        message={userMessage(error, 'No se pudo cargar la factura.')}
        busy={query.isFetching || test.isFetching}
        onRetry={() => {
          void query.refetch();
          void test.refetch();
        }}
      />
    ) : (
      <p aria-busy="true" className="text-sm text-text-muted">
        Cargando…
      </p>
    );
  }
  return <Invoice detail={detail} caseId={caseId} instructions={!!test.data.summary.instructions} />;
}

function Invoice({
  detail,
  caseId,
  instructions,
}: {
  detail: LabTestCaseDetailDto;
  caseId: string;
  instructions: boolean;
}) {
  const versions = useVersions(detail.summary, detail.trials, instructions);
  const rounds = detail.trials.filter((t) => t.number <= ROUNDS);
  const confirmations = detail.trials.filter((t) => t.number > ROUNDS);
  const c = detail.summary;
  return (
    <>
      <p className="text-sm font-semibold text-text-main [overflow-wrap:anywhere]">
        {[c.supplierName || c.fileName, voucherOf(c)].filter(Boolean).join(' · ')}
      </p>
      <SetupSection id="lecturas" title="Las tres lecturas">
        <Compared label="Las tres lecturas" detail={detail} trials={rounds} versions={versions} />
        <NotRead trials={rounds} versions={versions} />
      </SetupSection>
      <Document caseId={caseId} />
      <LineSets detail={detail} trials={rounds.filter(came)} versions={versions} instructions={instructions} />
      {confirmations.length > 0 ? (
        <Confirmations detail={detail} trials={confirmations} versions={versions} />
      ) : null}
    </>
  );
}
