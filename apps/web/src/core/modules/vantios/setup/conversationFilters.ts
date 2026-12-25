/** The filters of Setup › VantiOS › Conversaciones and how they travel in the URL. */

import { oneOf } from '@/core/setup/useUrlState';
import type { SortKey } from './conversationsFormat';

export const RANGES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: 'Últimos 30 días' },
  { days: 7, label: 'Últimos 7 días' },
  { days: 2, label: 'Ayer y hoy' },
  { days: 1, label: 'Hoy' },
];

export const APPS: ReadonlyArray<{ slug: string; label: string }> = [
  { slug: '', label: 'Todas' },
  { slug: 'arconte', label: 'Arconte' },
  { slug: 'sellium', label: 'Sellium' },
];

export interface Filters {
  q: string;
  persona: string;
  days: number;
  app: string;
  conError: boolean;
  marcadasNegativo: boolean;
  orden: SortKey;
  dir: 'asc' | 'desc';
  pagina: number;
}

export const INITIAL: Filters = {
  q: '',
  persona: '',
  days: 30,
  app: '',
  conError: false,
  marcadasNegativo: false,
  orden: 'fecha',
  dir: 'desc',
  pagina: 1,
};

/** The two result filters as one choice; both can still be asked for together. */
export const RESULTS = [
  { value: '', label: 'Todos', flags: { conError: false, marcadasNegativo: false } },
  { value: 'error', label: 'Con error', flags: { conError: true, marcadasNegativo: false } },
  { value: 'mala', label: 'Marcadas como malas', flags: { conError: false, marcadasNegativo: true } },
  { value: 'ambas', label: 'Con error y malas', flags: { conError: true, marcadasNegativo: true } },
];

export const resultOf = (f: Filters) =>
  RESULTS.find((r) => r.flags.conError === f.conError && r.flags.marcadasNegativo === f.marcadasNegativo)!.value;

const SORT_KEYS: readonly SortKey[] = [
  'titulo',
  'persona',
  'fecha',
  'turnos',
  'herramientas',
  'costo',
  'latencia',
  'estado',
];

/** The direction of a link without `dir`: text A to Z; numbers and dates, from the top. */
export const firstDirection = (key: SortKey): Filters['dir'] =>
  key === 'persona' || key === 'titulo' || key === 'estado' ? 'asc' : 'desc';

/** Unknown values fall back to the default. */
export function filtersFrom(params: URLSearchParams): Filters {
  const days = Number(params.get('dias'));
  const page = Number(params.get('pagina'));
  const orden = oneOf<SortKey>(params.get('orden'), SORT_KEYS, INITIAL.orden);
  const result = RESULTS.find((r) => r.value === params.get('resultado')) ?? RESULTS[0]!;
  return {
    q: params.get('q') ?? '',
    persona: params.get('persona') ?? '',
    days: RANGES.some((r) => r.days === days) ? days : INITIAL.days,
    app: APPS.find((a) => a.slug === params.get('app'))?.slug ?? '',
    ...result.flags,
    orden,
    dir: oneOf(params.get('dir'), ['asc', 'desc'] as const, firstDirection(orden)),
    pagina: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Defaults are not written. */
export function filtersToUrl(f: Filters): Record<string, string | null> {
  return {
    q: f.q,
    persona: f.persona,
    dias: f.days === INITIAL.days ? null : String(f.days),
    app: f.app,
    resultado: resultOf(f),
    orden: f.orden === INITIAL.orden ? null : f.orden,
    dir: f.dir === firstDirection(f.orden) ? null : f.dir,
    pagina: f.pagina === 1 ? null : String(f.pagina),
  };
}
