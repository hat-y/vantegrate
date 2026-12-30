'use client';

import React from 'react';
import type { ArconteDocumentLine, LabTrialDto } from '@vantegrate/api-types';
import DataTable from '@/core/components/ui/DataTable';
import { formatMoney, formatNumber } from '@/core/modules/arconte/lib/format';
import { SetupRowCard, SetupSection } from '@/core/setup/components/ui';
import { NOT_READ } from './values';

type Line = ArconteDocumentLine;
type Version = { key: string; label: string; has: (t: LabTrialDto) => boolean };
type Shown = (value: string, currency: string | undefined) => string;

const text: Shown = (value) => value;
/** The rule of `line_failure` in `lab_grading.rs`: these count, the rest only informs. */
const DATA: { key: Exclude<keyof Line, 'lineNumber'>; label: string; counts: boolean; shown: Shown }[] = [
  { key: 'description', label: 'Descripción', counts: false, shown: text },
  { key: 'code', label: 'Código', counts: false, shown: text },
  { key: 'unit', label: 'Unidad', counts: false, shown: text },
  { key: 'quantity', label: 'Cantidad', counts: true, shown: (v) => formatNumber(v, 0, 4) },
  { key: 'unitPrice', label: 'Precio unitario', counts: true, shown: formatMoney },
  { key: 'vatRate', label: 'IVA', counts: true, shown: (v) => `${formatNumber(v, 0, 2)} %` },
  { key: 'amount', label: 'Importe', counts: true, shown: formatMoney },
];

const sameDatum = (counts: boolean, a: string | undefined, b: string | undefined) =>
  a === b || (counts && a !== undefined && b !== undefined && Number(a) === Number(b));

/** A line in one go: what it is and, after it, its figures. */
function told(line: Line, currency: string | undefined): [string, string] {
  const figures = [
    line.code,
    [line.quantity ? formatNumber(line.quantity, 0, 4) : null, line.unit].filter(Boolean).join(' '),
    line.unitPrice ? `${formatMoney(line.unitPrice, currency)} cada uno` : null,
    line.vatRate ? `IVA ${formatNumber(line.vatRate, 0, 2)} %` : null,
    line.amount ? formatMoney(line.amount, currency) : null,
  ];
  return [line.description ?? 'Sin descripción', figures.filter(Boolean).join(' · ')];
}

type Said = { text: string; wrong: boolean };

/** What a reading said of a line that is not what it should say; nothing when it is. */
function differencesOf(expected: Line | undefined, read: Line | undefined, currency: string | undefined): Said[] {
  if (!expected && !read) return [];
  if (!read) return [{ text: NOT_READ, wrong: true }];
  if (!expected) return [{ text: told(read, currency).filter(Boolean).join(' · '), wrong: true }];
  return DATA.filter(({ key, counts }) => !sameDatum(counts, expected[key], read[key])).map(
    ({ key, label, counts, shown }) => {
      const value = read[key];
      return { text: `${label}: ${value === undefined ? NOT_READ : shown(value, currency)}`, wrong: counts };
    },
  );
}

type Answer = { said: Said[]; times: number };

/** What the readings of a version said of a line, each different answer once. */
function answersOf(readings: LabTrialDto[], expected: Line | undefined, index: number, currency: string | undefined) {
  const answers = new Map<string, Answer>();
  for (const reading of readings) {
    const said = differencesOf(expected, reading.lines[index], currency);
    const key = JSON.stringify(said);
    const known = answers.get(key);
    if (known) known.times += 1;
    else answers.set(key, { said, times: 1 });
  }
  return [...answers.values()];
}

function Answers({ answers, readings }: { answers: Answer[]; readings: number }) {
  if (readings === 0) return <>—</>;
  return (
    <div className="space-y-2 whitespace-normal [overflow-wrap:anywhere]">
      {answers.map(({ said, times }) => {
        const count = answers.length > 1 ? `${times} de ${readings}` : null;
        if (said.length === 0) return <p key="same">{count ? `${count}: Igual` : 'Igual'}</p>;
        return (
          <div key={JSON.stringify(said)}>
            {count ? <p className="font-semibold">{count}</p> : null}
            {said.map((s) => (
              <p key={s.text} className={s.wrong ? 'font-semibold text-status-danger' : 'text-text-muted'}>
                {s.wrong ? `${s.text} · mal` : `${s.text} (solo informa)`}
              </p>
            ))}
          </div>
        );
      })}
    </div>
  );
}

type Row = { index: number; expected: Line | undefined; answers: Answer[][] };

/** The lines some reading said otherwise, each beside what it should say. Compared by position, as they are graded. */
export function LineDifferences({
  expected,
  trials,
  versions,
  currency,
}: {
  expected: Line[];
  /** The readings that came. */
  trials: LabTrialDto[];
  versions: Version[];
  currency: string | undefined;
}) {
  const readings = versions.map((v) => trials.filter(v.has));
  const count = Math.max(expected.length, ...trials.map((t) => t.lines.length));
  if (count === 0 || trials.length === 0) return null;
  const rows: Row[] = Array.from({ length: count }, (_, index) => ({
    index,
    expected: expected[index],
    answers: readings.map((mine) => answersOf(mine, expected[index], index, currency)),
  })).filter((row) => row.answers.some((all) => all.some((a) => a.said.length > 0)));
  const equal = count - rows.length;
  const hint =
    rows.length === 0
      ? count === 1
        ? 'El renglón salió igual en todas las lecturas.'
        : `Los ${count} renglones salieron iguales en todas las lecturas.`
      : equal > 0
        ? `${equal} de ${count} renglones ${equal === 1 ? 'salió igual' : 'salieron iguales'} en todas las lecturas.`
        : undefined;
  const should = ({ index, expected: line }: Row) => {
    const [name, figures] = line ? told(line, currency) : ['No lo trae', ''];
    return (
      <div className="whitespace-normal [overflow-wrap:anywhere]">
        <span className="block font-semibold text-text-main">{`${index + 1}. ${name}`}</span>
        {figures ? <span className="block font-normal text-text-muted">{figures}</span> : null}
      </div>
    );
  };
  const minWidth = versions.length > 2 ? 140 : 200;
  return (
    <SetupSection id="renglones" title="Renglones" hint={hint}>
      {rows.length > 0 ? (
        <DataTable
          rows={rows}
          rowKey={(row) => String(row.index)}
          ariaLabel="Renglones"
          columns={[
            { key: 'expected', header: 'Tenía que decir', minWidth: 220, rowHeader: true, cellClassName: 'align-top!', cell: should },
            ...versions.map((v, i) => ({
              key: v.key,
              header: v.label,
              headerNode: <span className="block whitespace-normal! [overflow-wrap:anywhere]">{v.label}</span>,
              minWidth,
              cellClassName: 'align-top!',
              cell: (row: Row) => <Answers answers={row.answers[i]} readings={readings[i].length} />,
            })),
          ]}
          renderMobileCard={(row) => (
            <SetupRowCard
              dense
              title={should(row)}
              lines={versions.map((v, i) => (
                <div key={v.key}>
                  <p className="font-semibold text-text-main">{v.label}</p>
                  <Answers answers={row.answers[i]} readings={readings[i].length} />
                </div>
              ))}
            />
          )}
        />
      ) : null}
    </SetupSection>
  );
}
