import type {
  VantiosDiffKind,
  VantiosFieldDiffDto,
  VantiosProfileContentDto,
} from '@vantegrate/api-types';

// The api-types package has no runtime module: the enum values are written as their wire strings.
const SAME = 'same' as VantiosDiffKind;
const ADDED = 'added' as VantiosDiffKind;
const REMOVED = 'removed' as VantiosDiffKind;

/** Cap per field so the O(n·m) table stays small (a field is at most 2000 characters). */
const MAX_LINES = 400;

type Line = VantiosFieldDiffDto['lines'][number];

/** Line diff by longest common subsequence: what a version removed and added over the previous. */
export function diffLines(before: string, after: string): Line[] {
  const a = before === '' ? [] : before.split('\n').slice(0, MAX_LINES);
  const b = after === '' ? [] : after.split('\n').slice(0, MAX_LINES);
  const t: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    }
  }
  const out: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: SAME, text: a[i] });
      i++;
      j++;
    } else if (t[i + 1][j] >= t[i][j + 1]) {
      out.push({ kind: REMOVED, text: a[i++] });
    } else {
      out.push({ kind: ADDED, text: b[j++] });
    }
  }
  while (i < a.length) out.push({ kind: REMOVED, text: a[i++] });
  while (j < b.length) out.push({ kind: ADDED, text: b[j++] });
  return out;
}

export const APP_LABELS: Record<string, string> = { arconte: 'Arconte', sellium: 'Sellium' };

const TEXT_FIELDS: { field: keyof VantiosProfileContentDto; label: string }[] = [
  { field: 'about', label: 'Quiénes somos' },
  { field: 'glossary', label: 'Glosario' },
  { field: 'businessRules', label: 'Reglas del negocio' },
  { field: 'tone', label: 'Tono' },
  { field: 'toneNote', label: 'Nota de tono' },
];

/** The same field diffs `GET /draft/diff` answers, for two versions already loaded. */
export function diffContents(
  before: VantiosProfileContentDto | null,
  after: VantiosProfileContentDto,
): VantiosFieldDiffDto[] {
  const fields: VantiosFieldDiffDto[] = [];
  const push = (field: string, label: string, was: string, now: string) => {
    const lines = diffLines(was, now);
    fields.push({ field, label, changed: lines.some((l) => l.kind !== SAME), lines });
  };
  for (const { field, label } of TEXT_FIELDS) {
    push(field, label, before ? String(before[field] ?? '') : '', String(after[field] ?? ''));
  }
  const slugs = new Set([...Object.keys(before?.appAddenda ?? {}), ...Object.keys(after.appAddenda ?? {})]);
  for (const slug of [...slugs].sort()) {
    push(
      `addendum.${slug}`,
      `Addendum de ${APP_LABELS[slug] ?? slug}`,
      before?.appAddenda?.[slug] ?? '',
      after.appAddenda?.[slug] ?? '',
    );
  }
  return fields;
}
