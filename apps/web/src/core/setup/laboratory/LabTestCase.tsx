'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  ArconteDocumentLine,
  ArconteReadField,
  LabTestCaseDetailDto,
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
import { formatValue, labelOf, NOT_READ, voucherOf } from './values';

/** Past these, a reading is a confirmation. */
const ROUNDS = 3;

const valueOf = (fields: ArconteReadField[], field: string) => fields.find((f) => f.field === field)?.value;

/** A reading that came: one that failed or has not ended says nothing about any datum. */
const came = (t: LabTrialDto) => !t.error && typeof t.passed === 'boolean';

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
  onlyFailed,
}: {
  label: string;
  detail: LabTestCaseDetailDto;
  trials: LabTrialDto[];
  onlyFailed?: boolean;
}) {
  const read = trials.filter(came);
  const currency = valueOf(detail.expected, 'currency');
  const show = (field: string, absent: string) => (value: string | undefined) =>
    value === undefined ? absent : formatValue(field, value, currency);
  const expected = (row: Row) => show(row.field, 'No lo trae')(valueOf(detail.expected, row.field));
  const version = (tried: boolean, row: Row) => {
    const mine = read.filter((t) => t.tried === tried);
    if (mine.length === 0) return '—';
    const answers = answersOf(mine, row.field, show(row.field, NOT_READ));
    return (
      <div className="whitespace-normal">
        {answers.map((a) => (
          <span
            key={`${a.text}-${a.wrong}`}
            className={`block [overflow-wrap:anywhere] ${a.wrong ? 'font-semibold text-status-danger' : ''}`}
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
        { key: 'field', header: 'Dato', minWidth: 160, rowHeader: true, cell: (row) => labelOf(row.field) },
        { key: 'expected', header: 'Tenía que decir', minWidth: 160, cell: expected },
        { key: 'used', header: 'El de hoy', minWidth: 180, cell: (row) => version(false, row) },
        { key: 'tried', header: 'A prueba', minWidth: 180, cell: (row) => version(true, row) },
      ]}
      renderMobileCard={(row) => (
        <SetupRowCard
          dense
          title={labelOf(row.field)}
          lines={[
            `Tenía que decir: ${expected(row)}`,
            <div key="used">El de hoy: {version(false, row)}</div>,
            <div key="tried">A prueba: {version(true, row)}</div>,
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

function LineSets({ detail, trials }: { detail: LabTestCaseDetailDto; trials: LabTrialDto[] }) {
  const currency = valueOf(detail.expected, 'currency');
  const sets = [
    { title: 'Tenían que decir', all: [detail.expectedLines] },
    { title: 'El de hoy', all: linesRead(trials.filter((t) => !t.tried)) },
    { title: 'A prueba', all: linesRead(trials.filter((t) => t.tried)) },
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
                {set.all.length > 1 ? <p className="text-sm text-text-muted">{`Versión ${index + 1}`}</p> : null}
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
function NotRead({ trials }: { trials: LabTrialDto[] }) {
  const missing = trials.filter((t) => !came(t));
  if (missing.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-status-danger">
      {missing.map((t) => (
        <li key={`${t.tried}-${t.number}`}>
          {`${t.tried ? 'A prueba' : 'El de hoy'}, lectura ${t.number}: ${t.error ?? 'Sin leer.'}`}
        </li>
      ))}
    </ul>
  );
}

/** What failed in the ten further readings; the rest was as expected. */
function Confirmations({ detail, trials }: { detail: LabTestCaseDetailDto; trials: LabTrialDto[] }) {
  const failed = new Set(trials.filter(came).flatMap((t) => t.failed));
  const label = 'Lecturas de confirmación';
  return (
    <SetupSection id="confirmacion" title={label} hint="Para ver si el error grave se repite.">
      {trials.length > 0 && trials.every((t) => came(t) && t.passed) ? (
        <p className="text-sm text-text-main">El error no se repitió.</p>
      ) : null}
      {[...failed].some((field) => field !== 'lines') ? (
        <Compared label={label} detail={detail} trials={trials} onlyFailed />
      ) : null}
      {[false, true].map((tried) => {
        const read = trials.filter((t) => came(t) && t.tried === tried);
        const wrong = read.filter((t) => t.failed.includes('lines')).length;
        return wrong > 0 ? (
          <p key={String(tried)} className="text-sm text-text-main">
            {`${tried ? 'A prueba' : 'El de hoy'}: renglones mal en ${wrong} de ${read.length} lecturas.`}
          </p>
        ) : null;
      })}
      <NotRead trials={trials} />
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
  const detail = query.data;
  if (!detail) {
    return query.isError ? (
      <LoadFailure
        message={userMessage(query.error, 'No se pudo cargar la factura.')}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    ) : (
      <p aria-busy="true" className="text-sm text-text-muted">
        Cargando…
      </p>
    );
  }
  const rounds = detail.trials.filter((t) => t.number <= ROUNDS);
  const confirmations = detail.trials.filter((t) => t.number > ROUNDS);
  const c = detail.summary;
  return (
    <>
      <p className="text-sm font-semibold text-text-main [overflow-wrap:anywhere]">
        {[c.supplierName || c.fileName, voucherOf(c)].filter(Boolean).join(' · ')}
      </p>
      <SetupSection id="lecturas" title="Las tres lecturas">
        <Compared label="Las tres lecturas" detail={detail} trials={rounds} />
        <NotRead trials={rounds} />
      </SetupSection>
      <Document caseId={caseId} />
      <LineSets detail={detail} trials={rounds.filter(came)} />
      {confirmations.length > 0 ? <Confirmations detail={detail} trials={confirmations} /> : null}
    </>
  );
}
