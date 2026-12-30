'use client';

/**
 * The right values of a case while a person edits them: the text of each control over the value it
 * started from, so only what was really changed is sent.
 */

import { useState } from 'react';
import type { ArconteDocument, ArconteDocumentLine } from '@vantegrate/api-types';
import { dmyToIso, formatNumber, isoToDmy, parseAmount } from '@/core/modules/arconte/lib/format';
import { LINE_FIELDS, linesChanged, linesFromDoc, linesPayload, type LineDraft } from '@/core/modules/arconte/lib/review';
import type { CaseValue } from './api';
import { AMOUNTS, DATA_FIELDS, DATES } from './values';

export type Values = Record<string, string | null>;

export interface CaseData {
  values: Values;
  lines: ArconteDocumentLine[];
  /** What the model read; `null` when no reading is known. */
  read: Values | null;
  readLines: ArconteDocumentLine[] | null;
}

export function textFor(field: string, value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (DATES.includes(field)) return isoToDmy(value) || value;
  if (AMOUNTS.includes(field)) return formatNumber(value, 2, 2) || value;
  return value;
}

/** What a text says: `null` for an empty one, `undefined` when it cannot be understood. */
function valueFor(field: string, text: string, base: string | null | undefined): string | null | undefined {
  if (text === textFor(field, base)) return base ?? null;
  const typed = text.trim();
  if (!typed) return null;
  if (DATES.includes(field)) return dmyToIso(typed) ?? undefined;
  if (AMOUNTS.includes(field)) return parseAmount(typed)?.toFixed(2);
  return typed;
}

/** The form two writings of the same datum share; the rule of `comparable` in `agent_lab_cases.rs`. */
function comparable(field: string, value: string | null): string | null {
  const text = value?.trim() || null;
  if (field === 'supplierForeign') return String(text === 'true');
  if (text === null) return null;
  if (AMOUNTS.includes(field)) return String(Number(text));
  if (field === 'supplierTaxId' || field === 'buyerTaxId') return text.replace(/\D/g, '') || text;
  if (field === 'letter' || field === 'currency') return text.toUpperCase();
  return text;
}

const sameValue = (field: string, a: string | null, b: string | null) => comparable(field, a) === comparable(field, b);

export const draftsOf = (lines: ArconteDocumentLine[]) => linesFromDoc({ lines } as ArconteDocument);

const NUMERIC_LINE = ['quantity', 'unitPrice', 'vatRate', 'amount'] as const;

const numbered = (lines: LineDraft[]): ArconteDocumentLine[] =>
  linesPayload(lines).map((line, index) => ({ lineNumber: index + 1, ...line }) as ArconteDocumentLine);

export function useCaseDraft(data: CaseData) {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [lineEdits, setLineEdits] = useState<LineDraft[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const baseLines = draftsOf(data.lines);
  const lines = lineEdits ?? baseLines;
  const text = (field: string) => edits[field] ?? textFor(field, data.values[field]);
  const value = (field: string) => valueFor(field, text(field), data.values[field]);

  const changedLines =
    lineEdits !== null &&
    (lineEdits.length !== baseLines.length ||
      lineEdits.some((line, i) => LINE_FIELDS.some((f) => line[f] !== baseLines[i][f])));
  const dirty = changedLines || Object.keys(edits).some((field) => edits[field] !== textFor(field, data.values[field]));

  const forget = (pointer: string) =>
    setErrors((current) => (pointer in current ? { ...current, [pointer]: '' } : current));

  /** What is wrong with what was typed, by the same pointers the API uses. */
  const problems = () => {
    const found: Record<string, string> = {};
    for (const { field } of DATA_FIELDS) {
      if (value(field) === undefined) {
        found[`/fields/${field}`] = DATES.includes(field)
          ? 'Fecha inválida. Usá dd/mm/aaaa.'
          : 'Escribí un número, por ejemplo 1.234,50.';
      }
    }
    lines.forEach((line, i) => {
      for (const f of NUMERIC_LINE) {
        if (line[f].trim() && parseAmount(line[f]) === null) found[`/lines/${i}/${f}`] = 'Escribí un número.';
      }
    });
    return found;
  };

  return {
    data,
    text,
    value,
    lines,
    dirty,
    errors,
    setErrors,
    problems,
    setField: (field: string, next: string) => {
      setEdits((current) => ({ ...current, [field]: next }));
      forget(`/fields/${field}`);
    },
    setLines: (next: LineDraft[], touched?: string) => {
      setLineEdits(next);
      // A line added or removed moves the others: their errors no longer point at them.
      if (touched) forget(touched);
      else setErrors({});
    },
    /** `false` when the reading is unknown or this datum is as it was read. */
    corrected: (field: string) => {
      if (!data.read) return false;
      const now = value(field);
      return now !== undefined && !sameValue(field, now, data.read[field] ?? null);
    },
    linesCorrected: data.readLines !== null && linesChanged(draftsOf(data.readLines), lines),
    allFields: (): CaseValue[] => DATA_FIELDS.map(({ field }) => ({ field, value: value(field) ?? null })),
    changedFields: (): CaseValue[] =>
      DATA_FIELDS.filter(({ field }) => value(field) !== (data.values[field] ?? null)).map(({ field }) => ({
        field,
        value: value(field) ?? null,
      })),
    /** The lines to send, or `null` when they are still the ones it started from. */
    changedLines: () => (lineEdits && linesChanged(baseLines, lineEdits) ? numbered(lineEdits) : null),
    reset: () => {
      setEdits({});
      setLineEdits(null);
      setErrors({});
    },
  };
}

export type CaseDraft = ReturnType<typeof useCaseDraft>;
