'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabFieldFailuresDto, LabTestCaseDto, LabTestDetailDto, LabVersionResultDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { formatBusinessDate, formatNumber, formatSeconds } from '@/core/modules/arconte/lib/format';
import { formatUsd } from '@/core/modules/vantios/setup/money';
import {
  SetupPanel,
  SetupPanelFacts,
  SetupRowCard,
  SetupSection,
  setupBtn,
  setupRowLink,
} from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { POLL_MS, TESTS_KEY, tests } from './api';
import { useModelName } from './useModelName';
import { formatMicroUsd, formatSpent, labelOf, voucherOf } from './values';
import { isRunning, progressOf, REASON_TEXT, TEST_GROUP_LABEL, VERDICT_LABEL } from './verdict';

const chip = 'inline-block rounded-full border px-2 py-0.5 text-xs font-semibold';
const SERIOUS = `${chip} border-status-danger/30 bg-status-danger-soft text-status-danger`;
const PLAIN = `${chip} border-border-subtle bg-surface-alt text-text-main`;

function Running({ detail }: { detail: LabTestDetailDto }) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const test = detail.summary;
  const nameOf = useModelName();
  const stop = useMutation({
    mutationFn: () => tests.stop(test.id),
    onSuccess: (summary) => {
      client.setQueryData<LabTestDetailDto>([...TESTS_KEY, test.id], (now) => (now ? { ...now, summary } : now));
      return client.invalidateQueries({ queryKey: TESTS_KEY });
    },
  });
  return (
    <SetupSection id="avance" title={`${nameOf(test.triedModel)} contra ${nameOf(test.usedModel)}`}>
      <p className="text-sm font-semibold text-text-main">{progressOf(test)}</p>
      <progress
        aria-label="Avance de la prueba"
        className="h-2 w-full appearance-none overflow-hidden rounded-full bg-surface-alt [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-alt [&::-webkit-progress-value]:bg-primary"
        value={test.readingsDone}
        max={test.readingsTotal}
      />
      <p className="text-sm text-text-muted">
        {`Gastado ${formatSpent(test.costMicroUsd, test.unknownCosts)} de ${formatUsd(test.maxCostCents)}`}
      </p>
      {/* Asked to stop: it stays `running` until the readings in course are saved. */}
      {stop.isSuccess ? (
        <p role="status" className="text-sm text-text-main">
          Frenando…
        </p>
      ) : (
        <button type="button" className={setupBtn} disabled={stop.isPending} onClick={() => setAsking(true)}>
          Frenar
        </button>
      )}
      {stop.error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {userMessage(stop.error, 'No se pudo frenar la prueba. Intentá de nuevo.')}
        </p>
      ) : null}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          stop.mutate();
        }}
        title="¿Frenar la prueba?"
        description="Lo que ya se leyó se conserva."
        message={null}
        confirmLabel="Frenar"
      />
    </SetupSection>
  );
}

const ofReadings = (n: number, v: LabVersionResultDto) => `${n} de ${v.readings}`;

/** Never a bare zero: with few invoices none failing still leaves room for some. */
function silent(v: LabVersionResultDto, comparable: number): React.ReactNode {
  if (comparable === 0) return '—';
  const lecturas = v.silentErrors === 1 ? 'lectura' : 'lecturas';
  const facturas = v.silentInvoices === 1 ? 'factura' : 'facturas';
  return (
    <>
      {v.silentErrors === 0 ? 'Ninguno' : `${v.silentErrors} ${lecturas}, en ${v.silentInvoices} ${facturas}`}
      <span className="block text-text-muted">
        {`Podría llegar hasta ${formatNumber(v.silentUpperPerMille / 10, 0, 1)} % de las facturas`}
      </span>
    </>
  );
}

type Measure = { key: string; label: string; of: (v: LabVersionResultDto) => React.ReactNode };

const seconds = (ms: number | undefined) => (typeof ms === 'number' ? formatSeconds(ms) : '—');

function Versions({ detail }: { detail: LabTestDetailDto }) {
  const nameOf = useModelName();
  const { used, tried, comparable } = detail;
  if (!used || !tried) return null;
  const measures: Measure[] = [
    { key: 'passed', label: 'Facturas que pasan', of: (v) => (comparable ? `${v.passed} de ${comparable}` : '—') },
    { key: 'silent', label: 'Errores graves que nadie revisaría', of: (v) => silent(v, comparable) },
    { key: 'review', label: 'Lecturas a revisar', of: (v) => ofReadings(v.sentToReview, v) },
    {
      key: 'cost',
      label: 'Costo por lectura',
      of: (v) =>
        typeof v.medianCostMicroUsd === 'number' ? formatMicroUsd(v.medianCostMicroUsd) : 'Sin costo informado',
    },
    { key: 'time', label: 'Demora habitual', of: (v) => seconds(v.medianLatencyMs) },
    { key: 'slow', label: 'Las más lentas', of: (v) => seconds(v.slowLatencyMs) },
    ...(used.connectionErrors + tried.connectionErrors > 0
      ? [{ key: 'errors', label: 'Errores de conexión', of: (v: LabVersionResultDto) => v.connectionErrors }]
      : []),
  ];
  const columns: DataTableColumn<Measure>[] = [
    { key: 'measure', header: 'Medida', minWidth: 200, rowHeader: true, cell: (m) => m.label },
    { key: 'used', header: 'El de hoy', minWidth: 180, cell: (m) => <div className="whitespace-normal">{m.of(used)}</div> },
    { key: 'tried', header: 'A prueba', minWidth: 180, cell: (m) => <div className="whitespace-normal">{m.of(tried)}</div> },
  ];
  return (
    <SetupSection id="versiones" title="Los dos, lado a lado" hint={`El de hoy: ${nameOf(used.model)}. A prueba: ${nameOf(tried.model)}.`}>
      <DataTable
        rows={measures}
        columns={columns}
        rowKey={(m) => m.key}
        ariaLabel="Los dos modelos"
        renderMobileCard={(m) => (
          <SetupRowCard
            dense
            title={m.label}
            lines={[
              <React.Fragment key="used">El de hoy: {m.of(used)}</React.Fragment>,
              <React.Fragment key="tried">A prueba: {m.of(tried)}</React.Fragment>,
            ]}
          />
        )}
      />
    </SetupSection>
  );
}

function FailuresTable({ rows, label }: { rows: LabFieldFailuresDto[]; label: string }) {
  const name = (f: LabFieldFailuresDto) => (
    <span className="flex flex-wrap items-center gap-2 font-semibold">
      {labelOf(f.field)}
      {f.serious && !f.onlyInforms ? <span className={SERIOUS}>Grave</span> : null}
    </span>
  );
  return (
    <DataTable
      rows={rows}
      rowKey={(f) => f.field}
      ariaLabel={label}
      columns={[
        { key: 'field', header: 'Dato', minWidth: 200, rowHeader: true, cell: name },
        { key: 'used', header: 'El de hoy', minWidth: 110, align: 'right', cell: (f) => f.used },
        { key: 'tried', header: 'A prueba', minWidth: 110, align: 'right', cell: (f) => f.tried },
      ]}
      renderMobileCard={(f) => (
        <SetupRowCard dense title={name(f)} lines={[`El de hoy: ${f.used} · A prueba: ${f.tried}`]} />
      )}
    />
  );
}

function Failures({ fields }: { fields: LabFieldFailuresDto[] }) {
  const counted = fields.filter((f) => !f.onlyInforms);
  const informs = fields.filter((f) => f.onlyInforms);
  if (fields.length === 0) return null;
  return (
    <SetupSection id="datos" title="Qué datos fallan" hint="Cuántas lecturas erraron cada uno.">
      {counted.length > 0 ? <FailuresTable rows={counted} label="Datos que fallan" /> : null}
      {informs.length > 0 ? (
        <>
          <h3 className="text-sm font-semibold text-text-main">Solo informan, no deciden</h3>
          <FailuresTable rows={informs} label="Datos que solo informan" />
        </>
      ) : null}
    </SetupSection>
  );
}

const allPassed = (passed: number, read: number) => read === 3 && passed === 3;
const failedSome = (passed: number, read: number) => read === 3 && passed < 3;

function Outcome({ invoice: c }: { invoice: LabTestCaseDto }) {
  const lost = allPassed(c.usedPassed, c.usedRead) && failedSome(c.triedPassed, c.triedRead);
  const won = allPassed(c.triedPassed, c.triedRead) && failedSome(c.usedPassed, c.usedRead);
  return (
    <span className="flex flex-wrap gap-1">
      {lost ? <span className={PLAIN}>La pierde</span> : null}
      {won ? <span className={PLAIN}>La gana</span> : null}
      {c.seriousConfirmed === true ? <span className={SERIOUS}>Falla grave confirmada</span> : null}
      {c.seriousConfirmed === false ? <span className={SERIOUS}>Para mirar</span> : null}
    </span>
  );
}

const passedOf = (c: LabTestCaseDto) =>
  `Pasó: el de hoy ${c.usedPassed} de ${c.usedRead} · a prueba ${c.triedPassed} de ${c.triedRead}`;

function failedOf(c: LabTestCaseDto): string {
  const list = (fields: string[]) => fields.map(labelOf).join(', ');
  return [
    c.usedFailed.length ? `El de hoy: ${list(c.usedFailed)}` : null,
    c.triedFailed.length ? `A prueba: ${list(c.triedFailed)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function Invoices({ detail, onOpen }: { detail: LabTestDetailDto; onOpen: (caseId: string) => void }) {
  if (detail.cases.length === 0) return null;
  const title = (c: LabTestCaseDto) => (
    <button type="button" className={setupRowLink} onClick={() => onOpen(c.id)}>
      {c.supplierName || c.fileName}
    </button>
  );
  return (
    <SetupSection
      id="facturas"
      title="Facturas con fallas"
      hint={`De ${detail.comparable} ${detail.comparable === 1 ? 'factura comparada' : 'facturas comparadas'}, pierde ${detail.lost} y gana ${detail.won}.`}
    >
      <DataTable
        rows={detail.cases}
        rowKey={(c) => c.id}
        ariaLabel="Facturas con fallas"
        columns={[
          {
            key: 'invoice',
            header: 'Factura',
            minWidth: 220,
            rowHeader: true,
            cell: (c) => (
              <div className="whitespace-normal">
                {title(c)}
                <span className="block text-text-muted">{voucherOf(c)}</span>
              </div>
            ),
          },
          { key: 'outcome', header: 'Qué pasó', minWidth: 160, cell: (c) => <Outcome invoice={c} /> },
          {
            key: 'failed',
            header: 'Qué falló',
            minWidth: 260,
            cell: (c) => (
              <div className="whitespace-normal">
                {failedOf(c)}
                <span className="block text-text-muted">{passedOf(c)}</span>
              </div>
            ),
          },
        ]}
        renderMobileCard={(c) => (
          <SetupRowCard
            title={title(c)}
            lines={[voucherOf(c), <Outcome key="outcome" invoice={c} />, failedOf(c), passedOf(c)]}
          />
        )}
      />
    </SetupSection>
  );
}

function Ended({ detail, onOpen }: { detail: LabTestDetailDto; onOpen: (caseId: string) => void }) {
  const nameOf = useModelName();
  const test = detail.summary;
  return (
    <>
      <SetupPanel
        id="resultado"
        eyebrow={`Resultado · facturas «${TEST_GROUP_LABEL[test.group]}»`}
        title={VERDICT_LABEL[test.verdict!]}
        subtitle={test.reason ? REASON_TEXT[test.reason](detail.marginPoints) : undefined}
        status={
          test.status === 'stopped' ? 'Frenada' : test.status === 'cap-reached' ? 'Llegó al máximo' : undefined
        }
      >
        <SetupPanelFacts
          facts={[
            ['A prueba', nameOf(test.triedModel)],
            ['El de hoy', nameOf(test.usedModel)],
            ['Gastó', formatSpent(test.costMicroUsd, test.unknownCosts)],
            ['Fecha', formatBusinessDate(test.createdAt)],
          ]}
        />
      </SetupPanel>
      <Versions detail={detail} />
      <Failures fields={detail.fields} />
      <Invoices detail={detail} onOpen={onOpen} />
    </>
  );
}

export function LabTest({ id, onOpen }: { id: string; onOpen: (caseId: string) => void }) {
  const detail = useQuery({
    queryKey: [...TESTS_KEY, id],
    queryFn: () => tests.get(id),
    retry: false,
    // Not asked while the page is hidden (`refetchIntervalInBackground` is off by default).
    refetchInterval: (query) => (query.state.data && isRunning(query.state.data.summary) ? POLL_MS : false),
  });
  if (detail.data) {
    return isRunning(detail.data.summary) ? <Running detail={detail.data} /> : <Ended detail={detail.data} onOpen={onOpen} />;
  }
  return detail.isError ? (
    <LoadFailure
      message={userMessage(detail.error, 'No se pudo cargar la prueba.')}
      busy={detail.isFetching}
      onRetry={() => void detail.refetch()}
    />
  ) : (
    <p aria-busy="true" className="text-sm text-text-muted">
      Cargando…
    </p>
  );
}
