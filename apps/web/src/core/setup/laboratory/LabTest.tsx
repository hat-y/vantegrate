'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import type {
  LabModelResultDto,
  LabTestCaseDto,
  LabTestCaseModelDto,
  LabTestDetailDto,
  LabTestDto,
  LabVerdictReason,
  LabVersionResultDto,
} from '@vantegrate/api-types';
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
import { blockedText } from './publish';
import { RulesChanges } from './RulesChanges';
import { useModelName } from './useModelName';
import { formatMicroUsd, formatSpent, labelOf, voucherOf } from './values';
import { SETTINGS_HREF } from './section';
import { casesHeadline, isRunning, progressOf, reasonText, verdictLabel } from './verdict';

const chip = 'inline-block rounded-full border px-2 py-0.5 text-xs font-semibold';
const SERIOUS = `${chip} border-status-danger/30 bg-status-danger-soft text-status-danger`;
const PLAIN = `${chip} border-border-subtle bg-surface-alt text-text-main`;
/** `DataTable` and the row link cut what does not fit; the names here are read whole. */
const WHOLE = 'whitespace-normal! [overflow-wrap:anywhere]';
/** In a card the figure follows its label on the same line. */
const AFTER_LABEL = '[&>div:first-child]:inline';
const heading = (name: string) => <span className={`block ${WHOLE}`}>{name}</span>;

/** What the models or versions tried are compared with. */
const usedName = (test: LabTestDto) => (test.instructions ? 'Las de hoy' : 'El de hoy');

/** What a test of instructions changed, from the copies it took when it started. */
function Changed({ detail }: { detail: LabTestDetailDto }) {
  const rules = detail.instructionsRules;
  return rules ? (
    <SetupSection id="que-cambio" title="Qué cambió">
      <RulesChanges current={rules.current} tried={rules.tried} />
    </SetupSection>
  ) : null;
}

function Running({ detail, canRun }: { detail: LabTestDetailDto; canRun: boolean }) {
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
    <>
      <SetupSection
        id="avance"
        title={
          test.instructions
            ? `${test.instructions.name} contra las de hoy`
            : `${test.models.map((m) => nameOf(m.model)).join(', ')} contra ${nameOf(test.usedModel)}`
        }
      >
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
        {!canRun ? null : stop.isSuccess ? (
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
      <Changed detail={detail} />
    </>
  );
}

const listed = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0];

/** How the column of a model tried is called; with one, as before there could be more. */
function useTriedName(used: string, several: boolean) {
  const nameOf = useModelName();
  return (model: string) =>
    !several ? 'A prueba' : model === used ? `${nameOf(model)}, para comprobar` : nameOf(model);
}

/**
 * What the one in use did, told once when it is the same against every model; its figures are over
 * the invoices comparable with each, so they may differ.
 */
function AgainstEach({ values, names }: { values: string[][]; names: string[] }) {
  const groups = new Map<string, { lines: string[]; names: string[] }>();
  values.forEach((lines, index) => {
    const key = lines.join('\n');
    const known = groups.get(key);
    if (known) known.names.push(names[index]);
    else groups.set(key, { lines, names: [names[index]] });
  });
  return (
    <>
      {[...groups.values()].map((group) => (
        <Told
          key={group.lines.join('\n')}
          lines={groups.size > 1 ? [`${group.lines[0]} (contra ${listed(group.names)})`, ...group.lines.slice(1)] : group.lines}
        />
      ))}
    </>
  );
}

/** A figure and, under it, what has to be read with it. */
function Told({ lines }: { lines: string[] }) {
  return (
    <div className="whitespace-normal">
      {lines[0]}
      {lines.slice(1).map((line) => (
        <span key={line} className="block text-text-muted">
          {line}
        </span>
      ))}
    </div>
  );
}

const ofReadings = (n: number, v: LabVersionResultDto) => `${n} de ${v.readings}`;

/** Never a bare zero: with few invoices none failing still leaves room for some. */
function silent(v: LabVersionResultDto, comparable: number): string[] {
  if (comparable === 0) return ['—'];
  const lecturas = v.silentErrors === 1 ? 'lectura' : 'lecturas';
  const facturas = v.silentInvoices === 1 ? 'factura' : 'facturas';
  return [
    v.silentErrors === 0 ? 'Ninguno' : `${v.silentErrors} ${lecturas}, en ${v.silentInvoices} ${facturas}`,
    `Podría llegar hasta ${formatNumber(v.silentUpperPerMille / 10, 0, 1)} % de las facturas`,
  ];
}

type Measure = { key: string; label: string; of: (v: LabVersionResultDto, comparable: number) => string[] };

const seconds = (ms: number | undefined) => (typeof ms === 'number' ? formatSeconds(ms) : '—');

function Versions({ detail }: { detail: LabTestDetailDto }) {
  const nameOf = useModelName();
  const { results, summary } = detail;
  const several = results.length > 1;
  const triedName = useTriedName(summary.usedModel, several);
  if (results.length === 0) return null;
  const names = results.map((r) => nameOf(r.model));
  const measures: Measure[] = [
    { key: 'passed', label: 'Facturas que pasan', of: (v, n) => [n ? `${v.passed} de ${n}` : '—'] },
    { key: 'silent', label: 'Errores graves que nadie revisaría', of: silent },
    { key: 'review', label: 'Lecturas a revisar', of: (v) => [ofReadings(v.sentToReview, v)] },
    {
      key: 'cost',
      label: 'Costo por lectura',
      of: (v) => [
        typeof v.medianCostMicroUsd === 'number' ? formatMicroUsd(v.medianCostMicroUsd) : 'Sin costo informado',
      ],
    },
    { key: 'time', label: 'Demora habitual', of: (v) => [seconds(v.medianLatencyMs)] },
    { key: 'slow', label: 'Las más lentas', of: (v) => [seconds(v.slowLatencyMs)] },
    ...(results.some((r) => r.used.connectionErrors + r.tried.connectionErrors > 0)
      ? [{ key: 'errors', label: 'Errores de conexión', of: (v: LabVersionResultDto) => [String(v.connectionErrors)] }]
      : []),
  ];
  const used = (m: Measure) => <AgainstEach values={results.map((r) => m.of(r.used, r.comparable))} names={names} />;
  const tried = (m: Measure, r: LabModelResultDto) => <Told lines={m.of(r.tried, r.comparable)} />;
  const minWidth = several ? 130 : 180;
  const columns: DataTableColumn<Measure>[] = [
    { key: 'measure', header: 'Medida', minWidth: several ? 150 : 200, rowHeader: true, cell: (m) => heading(m.label) },
    { key: 'used', header: usedName(summary), minWidth, cell: used },
    ...results.map((r) => ({
      key: r.model,
      header: triedName(r.model),
      headerNode: heading(triedName(r.model)),
      minWidth,
      cell: (m: Measure) => tried(m, r),
    })),
  ];
  return (
    <SetupSection
      id="versiones"
      title={several ? 'Lado a lado' : summary.instructions ? 'Las dos, lado a lado' : 'Los dos, lado a lado'}
      hint={
        summary.instructions
          ? undefined
          : `El de hoy: ${nameOf(summary.usedModel)}.${several ? '' : ` A prueba: ${names[0]}.`}`
      }
    >
      <DataTable
        rows={measures}
        columns={columns}
        rowKey={(m) => m.key}
        ariaLabel={summary.instructions ? 'Las dos' : several ? 'Los modelos' : 'Los dos modelos'}
        renderMobileCard={(m) => (
          <SetupRowCard
            dense
            title={m.label}
            lines={[
              <div key="used" className={AFTER_LABEL}>
                {usedName(summary)}: {used(m)}
              </div>,
              ...results.map((r) => (
                <div key={r.model} className={AFTER_LABEL}>
                  {triedName(r.model)}: {tried(m, r)}
                </div>
              )),
            ]}
          />
        )}
      />
    </SetupSection>
  );
}

/** A datum over every model: how often each version failed it, in the order of the results. */
type Failure = { field: string; serious: boolean; onlyInforms: boolean; used: number[]; tried: number[] };

/** The data some version failed, the most failed first. */
function failuresOf(results: LabModelResultDto[]): Failure[] {
  const all = new Map<string, Failure>();
  results.forEach((result, index) => {
    for (const f of result.fields) {
      const known = all.get(f.field) ?? {
        ...f,
        used: results.map(() => 0),
        tried: results.map(() => 0),
      };
      known.used[index] = f.used;
      known.tried[index] = f.tried;
      all.set(f.field, known);
    }
  });
  const rows = [...all.values()];
  const most = (f: Failure) => Math.max(...f.tried.map((n, i) => n + f.used[i]));
  return results.length > 1 ? rows.sort((a, b) => most(b) - most(a)) : rows;
}

type FailureData = { results: LabModelResultDto[]; usedLabel: string };

function FailuresTable({ rows, label, results, usedLabel }: { rows: Failure[]; label: string } & FailureData) {
  const nameOf = useModelName();
  const triedName = useTriedName(results[0].used.model, results.length > 1);
  const names = results.map((r) => nameOf(r.model));
  const used = (f: Failure) => <AgainstEach values={f.used.map((n) => [String(n)])} names={names} />;
  const name = (f: Failure) => (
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
        { key: 'field', header: 'Dato', minWidth: 160, rowHeader: true, cell: name },
        { key: 'used', header: usedLabel, minWidth: 100, align: 'right' as const, cell: used },
        ...results.map((r, index) => ({
          key: r.model,
          header: triedName(r.model),
          headerNode: heading(triedName(r.model)),
          minWidth: 110,
          align: 'right' as const,
          cell: (f: Failure) => f.tried[index],
        })),
      ]}
      renderMobileCard={(f) => (
        <SetupRowCard
          dense
          title={name(f)}
          lines={
            results.length > 1
              ? [
                  <div key="used" className={AFTER_LABEL}>
                    {usedLabel}: {used(f)}
                  </div>,
                  ...results.map((r, i) => `${triedName(r.model)}: ${f.tried[i]}`),
                ]
              : [`${usedLabel}: ${f.used[0]} · A prueba: ${f.tried[0]}`]
          }
        />
      )}
    />
  );
}

function Failures({ results, usedLabel }: FailureData) {
  const fields = failuresOf(results);
  const counted = fields.filter((f) => !f.onlyInforms);
  const informs = fields.filter((f) => f.onlyInforms);
  if (fields.length === 0) return null;
  return (
    <SetupSection id="datos" title="Qué datos fallan">
      {counted.length > 0 ? <FailuresTable rows={counted} label="Datos que fallan" results={results} usedLabel={usedLabel} /> : null}
      {informs.length > 0 ? (
        <>
          <h3 className="text-sm font-semibold text-text-main">Solo informan, no deciden</h3>
          <FailuresTable rows={informs} label="Datos que solo informan" results={results} usedLabel={usedLabel} />
        </>
      ) : null}
    </SetupSection>
  );
}

const allPassed = (passed: number, read: number) => read === 3 && passed === 3;
const failedSome = (passed: number, read: number) => read === 3 && passed < 3;

function chipsOf(c: LabTestCaseDto, m: LabTestCaseModelDto) {
  const lost = allPassed(c.usedPassed, c.usedRead) && failedSome(m.passed, m.read);
  const won = allPassed(m.passed, m.read) && failedSome(c.usedPassed, c.usedRead);
  if (!lost && !won && typeof m.seriousConfirmed !== 'boolean') return null;
  return (
    <>
      {lost ? <span className={PLAIN}>La pierde</span> : null}
      {won ? <span className={PLAIN}>La gana</span> : null}
      {m.seriousConfirmed === true ? <span className={SERIOUS}>Falla grave confirmada</span> : null}
      {m.seriousConfirmed === false ? <span className={SERIOUS}>Para mirar</span> : null}
    </>
  );
}

function Outcome({ invoice: c, triedName }: { invoice: LabTestCaseDto; triedName: (model: string) => string }) {
  if (c.models.length === 1) return <span className="flex flex-wrap gap-1">{chipsOf(c, c.models[0])}</span>;
  return (
    <>
      {c.models.map((m) => {
        const chips = chipsOf(c, m);
        return chips ? (
          <span key={m.model} className="flex flex-wrap items-center gap-1">
            <span>{`${triedName(m.model)}: `}</span>
            {chips}
          </span>
        ) : null;
      })}
    </>
  );
}

/** One version of a test on an invoice: how often it passed and what it failed. */
type Tally = { passed: number; read: number; failed: string[]; lines?: string[] };
type Version = { key: string; name: string; of: (c: LabTestCaseDto) => Tally | undefined };

/** The one in use first, then each one tried, in the order of the test. */
function versionsOf(test: LabTestDto, triedName: (model: string) => string): Version[] {
  return [
    {
      key: 'used',
      name: usedName(test),
      of: (c) => ({ passed: c.usedPassed, read: c.usedRead, failed: c.usedFailed, lines: c.usedLines }),
    },
    ...test.models.map(({ model }) => ({
      key: model,
      name: triedName(model),
      of: (c: LabTestCaseDto) => c.models.find((m) => m.model === model),
    })),
  ];
}

/** What can fail of the lines, as told; the last ones only inform, as in `line_failure`. */
const LINE_PARTS = new Map([
  ['missing', 'faltan'],
  ['extra', 'sobran'],
  ['quantity', 'cantidad'],
  ['unitPrice', 'precio unitario'],
  ['vatRate', 'IVA'],
  ['amount', 'importe'],
  ['description', 'descripción'],
  ['code', 'código'],
  ['unit', 'unidad'],
]);
const INFORMING_PARTS = ['description', 'code', 'unit'];
const spanishList = new Intl.ListFormat('es');

/** The data that every result saying something about says only inform. */
function informingFields(results: LabModelResultDto[]): Set<string> {
  const all = results.flatMap((r) => r.fields);
  const counting = new Set(all.filter((f) => !f.onlyInforms).map((f) => f.field));
  return new Set(all.map((f) => f.field).filter((field) => !counting.has(field)));
}

/**
 * What a version failed, what counts apart from what only informs (S26). If every reading passed,
 * it all only informs.
 */
function FailedData({ tally, informing }: { tally: Tally | undefined; informing: Set<string> }) {
  const counted: string[] = [];
  const informs: string[] = [];
  const allPass = tally?.passed === tally?.read;
  const tell = (text: string, onlyInforms: boolean) => (allPass || onlyInforms ? informs : counted).push(text);
  for (const field of tally?.failed ?? []) {
    // A server that does not say what of the lines failed leaves the list empty or out.
    const parts = field === 'lines' ? (tally?.lines ?? []).filter((part) => LINE_PARTS.has(part)) : [];
    if (parts.length === 0) {
      tell(labelOf(field), informing.has(field));
      continue;
    }
    const only = (part: string) => allPass || INFORMING_PARTS.includes(part);
    for (const onlyInforms of [false, true]) {
      const names = parts.filter((part) => only(part) === onlyInforms).map((part) => LINE_PARTS.get(part)!);
      if (names.length) tell(`Renglones: ${spanishList.format(names)}`, onlyInforms);
    }
  }
  return (
    <>
      {counted.length ? <p className="text-text-main">{counted.join(' · ')}</p> : null}
      {informs.length ? <p className="text-text-muted">{`Solo informa: ${informs.join(' · ')}`}</p> : null}
    </>
  );
}

const countOf = (tally: Tally | undefined) => (tally ? `${tally.passed} de ${tally.read}` : '—');

/** Side by side the counts stay on one line, whatever each version failed under them. */
const TOP = 'align-top!';

function Invoices({ detail, onOpen }: { detail: LabTestDetailDto; onOpen: (caseId: string) => void }) {
  const nameOf = useModelName();
  const several = detail.results.length > 1;
  const triedName = useTriedName(detail.summary.usedModel, several);
  const versions = versionsOf(detail.summary, triedName);
  const informing = informingFields(detail.results);
  if (detail.cases.length === 0) return null;
  const title = (c: LabTestCaseDto) => (
    <button type="button" className={`${setupRowLink} ${WHOLE}`} onClick={() => onOpen(c.id)}>
      {c.supplierName || c.fileName}
    </button>
  );
  const hint = several
    ? undefined
    : `De ${detail.comparable} ${detail.comparable === 1 ? 'factura comparada' : 'facturas comparadas'}, pierde ${detail.lost} y gana ${detail.won}.`;
  return (
    <SetupSection id="facturas" title="Facturas con fallas" hint={hint}>
      {several ? (
        <ul className="space-y-1 text-sm text-text-muted">
          {detail.results.map((r) => (
            <li key={r.model}>{`${nameOf(r.model)}: de ${r.comparable} comparadas, pierde ${r.lost} y gana ${r.won}.`}</li>
          ))}
        </ul>
      ) : null}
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
            cellClassName: TOP,
            cell: (c) => (
              <div className="whitespace-normal">
                {title(c)}
                <span className="block text-text-muted">{voucherOf(c)}</span>
              </div>
            ),
          },
          {
            key: 'outcome',
            header: 'Qué pasó',
            minWidth: several ? 220 : 160,
            cellClassName: TOP,
            cell: (c) => (
              <div className="space-y-1 whitespace-normal">
                <Outcome invoice={c} triedName={triedName} />
              </div>
            ),
          },
          ...versions.map((version) => ({
            key: version.key,
            header: version.name,
            headerNode: heading(version.name),
            minWidth: several ? 130 : 160,
            cellClassName: TOP,
            cell: (c: LabTestCaseDto) => {
              const tally = version.of(c);
              return (
                <div className={WHOLE}>
                  <span className="block font-semibold tabular-nums">{countOf(tally)}</span>
                  <FailedData tally={tally} informing={informing} />
                </div>
              );
            },
          })),
        ]}
        renderMobileCard={(c) => (
          <SetupRowCard
            title={title(c)}
            lines={[
              voucherOf(c),
              <Outcome key="outcome" invoice={c} triedName={triedName} />,
              ...versions.map((version) => {
                const tally = version.of(c);
                return (
                  <div key={version.key} className="[overflow-wrap:anywhere]">
                    <span className="font-semibold text-text-main">{`${version.name}: ${countOf(tally)}`}</span>
                    <FailedData tally={tally} informing={informing} />
                  </div>
                );
              }),
            ]}
          />
        )}
      />
    </SetupSection>
  );
}

/** The verdict of each model, in the order of the server. */
function Verdicts({ detail }: { detail: LabTestDetailDto }) {
  const triedName = useTriedName(detail.summary.usedModel, true);
  return (
    <>
      <ul aria-label="Resultado de cada modelo" className="mt-5 border-t border-panel-line pt-5">
        {/* Those that share the sentence under them stand together. */}
        {detail.results.map((r, index) => (
          <li key={r.model} className={index > 0 && detail.results[index - 1].reason !== r.reason ? 'mt-3' : ''}>
            <p className="font-semibold [overflow-wrap:anywhere]">{`${triedName(r.model)}: ${verdictLabel(r.verdict)}`}</p>
            {/* A sentence shared by results in a row is said once, under the last of them. */}
            {detail.results[index + 1]?.reason === r.reason ? null : (
              <p className="text-sm text-panel-muted">{reasonText(r.reason, detail.marginPoints)}</p>
            )}
          </li>
        ))}
      </ul>
      {detail.results.filter((r) => r.verdict === 'better').length > 1 ? (
        <p className="mt-3 text-sm font-semibold">Los que convienen no se compararon entre sí.</p>
      ) : null}
    </>
  );
}

function Ended({
  detail,
  canPublish,
  onOpen,
}: {
  detail: LabTestDetailDto;
  canPublish: boolean;
  onOpen: (caseId: string) => void;
}) {
  const nameOf = useModelName();
  const test = detail.summary;
  const several = detail.results.length > 1;
  const reasons = several ? detail.results.map((r) => r.reason) : [test.reason];
  const facts: (readonly [string, React.ReactNode])[] = [
    [test.instructions ? 'Modelo' : 'El de hoy', nameOf(test.usedModel)],
    ['Gastó', formatSpent(test.costMicroUsd, test.unknownCosts)],
    ['Fecha', formatBusinessDate(test.createdAt)],
  ];
  const blocked = canPublish ? blockedText(detail.publish?.reason) : undefined;
  return (
    <>
      {blocked ? <p className="text-sm text-text-main">{blocked}</p> : null}
      <SetupPanel
        id="resultado"
        eyebrow={`Resultado · ${casesHeadline(test)}`}
        title={several ? `${detail.results.length} modelos contra el de hoy` : verdictLabel(test.verdict!)}
        subtitle={
          !several && test.reason ? reasonText(test.reason, detail.marginPoints, !!test.instructions) : undefined
        }
        status={
          test.status === 'stopped' ? 'Frenada' : test.status === 'cap-reached' ? 'Llegó al máximo' : undefined
        }
      >
        {several ? <Verdicts detail={detail} /> : null}
        {reasons.includes('key-unavailable' as LabVerdictReason) ? (
          <Link href={SETTINGS_HREF} className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 sm:min-h-9">
            Ir a Ajustes
          </Link>
        ) : null}
        <SetupPanelFacts
          facts={
            several ? facts : [['A prueba', test.instructions?.name ?? nameOf(test.triedModel)], ...facts]
          }
        />
      </SetupPanel>
      <Changed detail={detail} />
      <Versions detail={detail} />
      <Failures results={detail.results} usedLabel={usedName(test)} />
      <Invoices detail={detail} onOpen={onOpen} />
    </>
  );
}

export function LabTest({
  id,
  canRun,
  canPublish,
  onOpen,
}: {
  id: string;
  canRun: boolean;
  /** The grant to publish: who has it is told why it can no longer be. */
  canPublish: boolean;
  onOpen: (caseId: string) => void;
}) {
  const detail = useQuery({
    queryKey: [...TESTS_KEY, id],
    queryFn: () => tests.get(id),
    retry: false,
    // Not asked while the page is hidden (`refetchIntervalInBackground` is off by default).
    refetchInterval: (query) => (query.state.data && isRunning(query.state.data.summary) ? POLL_MS : false),
  });
  if (detail.data) {
    return isRunning(detail.data.summary) ? <Running detail={detail.data} canRun={canRun} /> : <Ended detail={detail.data} canPublish={canPublish} onOpen={onOpen} />;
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
