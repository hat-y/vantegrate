// ---------------------------------------------------------------------------
// EntityList.tsx — metadata-driven paginated listing surface.
//
// Columns derive from listFields(objectKey); without `?fields=` or a saved
// view, `defaultListFields` picks them. Rows come from
// listRecords. The Name (or first) column links to detail; Acciones is an
// overflow menu (edit modal + delete).
//
// PR3a wiring (design #747 §4.1):
//   • Every column header sorts (<SortableHeader>).
//   • <Pagination> sits below the table; the parent EntityList computes the
//     prev/next hrefs from the URL state and the response envelope.
//   • The client-side `?q` needle loop (the page-scoped "coincidencias en
//     esta página" filter) is REMOVED. PR3a threads `q` to listRecords so
//     the toolbar's `?q=` write goes to the backend (D9 Option A).
//   • `?limit` and `?cursor` from PR2b are passed through.
//
// The person's saved view (their default) is applied under the URL: see `core/lib/listView.ts`.
//
// URL state: page, limit, cursor, sort, filter[<apiName>__<op>], q.
// NEVER branches on objectKey for behavior — only plural labels for chrome.
// ---------------------------------------------------------------------------

// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to EntityListToolbar; PR5a does not own this debt.
import React, { Suspense, type ReactNode } from 'react';
import Link from 'next/link';
import {
  buildListQuery,
  countRecords,
  getRecord,
  hydrateLookupFieldOptions,
  listFields,
  listRecords,
} from '@/core/lib/customObjectsClient';
import {
  type FieldDefinition,
  type RecordEnvelope,
  type RecordListCursorEnvelope,
  type RecordListOffsetEnvelope,
  isCursorEnvelope,
  isCursorUnstableSort,
  isInvalidSortKey,
} from '@/core/types/customObjects';
import PageHeader from '@/core/components/ui/PageHeader';
import ListActions from '@/core/modules/sellium/excel/ListActions';
import { EXPORT_GRANT, IMPORT_GRANT, listProfile } from '@/core/lib/registry/listProfiles';
import { listStates, withState, type ListState } from '@/core/lib/registry/listStates';
import ListStates, { type ListStateLink } from './ListStates';
import { cardSummary } from '@/core/lib/registry/listCard';
import EntityListRowActions from './EntityListRowActions';
import Pagination from './Pagination';
import EntityListClient from './EntityListClient';
import EntityListBulkTable from './EntityListBulkTable';
import { columnLayout, isNameField, nameType, renderCellValue, withComputed } from './listColumns';
import EntityListHotkeys from './EntityListHotkeys';
import RememberList from './RememberList';
import {
  displayFieldLabel,
  pluralLabelEs,
  type ObjectLabelInfo,
} from '@/core/lib/registry/entityLabels';
import { resolveObjectLabelInfo } from '@/core/lib/registry/objectLabels';
import { defaultListFields, fieldBaseName } from '@/core/lib/registry/defaultListColumns';
import { listViewPreferences } from '@/core/lib/viewPreferencesClient';
import { fromViewFilters } from '@/core/lib/filterLogic';
import { addressOf, appliedView, effectiveParams, speaksOfFilters } from '@/core/lib/listView';
import { conditionsAtFault, isFilterError } from '@/core/lib/filterConditions';
import { LAST_ASKABLE_PAGE, filterParamKey, parseFilters } from '@/core/lib/listParams';
import { SECTION_BUTTON, SectionMessage } from './RecordSection';
import { SavedViewProvider } from '@/core/hooks/useSavedView';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';
import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';
import { capabilitiesFromGrants, seesEveryRecord } from '@/core/lib/permissions/capabilitiesFromGrants';
import SortFeedback from './SortFeedback';
import { isNeverShown } from '@/core/lib/registry/recordLockedFields';
import RecycleBin from './RecycleBin';
import {
  PRODUCT_QUANTITY_COLUMN,
  columnLabel,
  computedColumns,
  computedFilterFields,
} from '@/core/lib/registry/computedColumns';
import { recordName } from '@/core/lib/registry/lookupNames';
import { isSqlOrderApiName } from '@/core/lib/registry/sqlOrderHelpers';

export interface EntityListProps {
  objectKey: string;
  slug: string;
  page?: number;
  pageSize?: number;
  sort?: string[];
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  /** When false, rows render aria-disabled with no pointer events. */
  canRead?: boolean;
  /** Effective `/me` grants for FLS column hiding. */
  grants?: readonly string[];
  /**
   * `delete` on the object: gates the Papelera de reciclaje entry and view (restore needs the same
   * right as delete, D66). Defaults to true; the backend enforces it either way.
   */
  canDelete?: boolean;
}

const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_CAP = 100;
const UNREADABLE_ROW_TITLE = 'No tenés permiso para ver este registro';

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

interface ParsedUrlState {
  activeSearch: string;
  activeFilter: Record<string, string>;
  listFilter: Record<string, unknown>;
  /** The same conditions, as `withState` reads them. */
  filter: Record<string, string>;
  /** Lisp filterLogic from URL; null when absent. */
  filterLogic: string | null;
  /**
   * Effective mode (S32): 'legacy' (offset: page/pageSize/total) by default;
   * 'cursor' only when the URL carries a cursor or a search (`q`), because the
   * Rust offset envelope ignores `q` and rejects `cursor` together with legacy.
   */
  mode: 'cursor' | 'legacy';
  /** Effective page (legacy only). */
  page: number;
  /** Effective page size. */
  pageSize: number;
  /** `?lowStock=1`: only the products at or under their minimum (the Panel's card). */
  lowStock: boolean;
  /** `?bin=1`: the Papelera de reciclaje of the object instead of the list. */
  bin: boolean;
  /** `?state=`: the state button chosen over the list. */
  state: string;
  /** `?productId=`: the orders with a line of this product (a product's «Ver todos»). */
  productId: string | undefined;
  /** Effective cursor (cursor only). */
  cursor: string | undefined;
  /** Effective sort (string[]). */
  sortKeys: string[];
  /** Effective fields (CSV). */
  fields: string[];
  /** Raw searchParams as flat keys for downstream propagation. */
  flatParams: URLSearchParams;
}

/** The query of the page as one set of parameters. */
async function readAddress(
  searchParams: Promise<Record<string, string | string[] | undefined>> | undefined,
): Promise<URLSearchParams> {
  const flat = new URLSearchParams();
  for (const [k, v] of Object.entries((await searchParams) ?? {})) {
    if (typeof v === 'string') flat.set(k, v);
    else if (Array.isArray(v)) flat.set(k, v.join(','));
  }
  return flat;
}

/** `address` is what the links keep; what is listed is `params`, the address over the view. */
function readUrlState(address: URLSearchParams, params: URLSearchParams = address): ParsedUrlState {
  const sp: Record<string, string> = {};
  for (const [k, v] of params) sp[k] = v;
  const limitRaw = firstString(sp.limit);
  const pageSizeRaw = firstString(sp.pageSize);
  const pageRaw = firstString(sp.page);
  const pageSize = clampPageSize(parseInt(limitRaw || pageSizeRaw, 10) || DEFAULT_PAGE_SIZE);
  const page = Math.min(Math.max(parseInt(pageRaw, 10) || 1, 1), LAST_ASKABLE_PAGE);
  const cursor = firstString(sp.cursor) || undefined;
  const activeSearch = firstString(sp.q);
  const mode: 'cursor' | 'legacy' = cursor || activeSearch.trim() ? 'cursor' : 'legacy';
  const activeFilter: Record<string, string> = {};
  for (const [key, raw] of params) {
    if (!key.startsWith('filter[') || !key.endsWith(']')) continue;
    const inner = key.slice('filter['.length, -1);
    // The backend rejects `__eq` as a suffix operator (eq is implicit).
    // Old URLs in the wild still carry `filter[status__eq]=value`; strip
    // the suffix so the custom-objects client rebuilds the URL as
    // `filter[status]=value` (the form the backend accepts).
    const apiName = inner.endsWith('__eq') ? inner.slice(0, -4) : inner;
    const value = firstString(raw);
    if (apiName && value) activeFilter[apiName] = value;
  }
  const sortRaw = firstString(sp.sort);
  const sortKeys = sortRaw
    ? sortRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const fieldsRaw = firstString(sp.fields);
  const fields = fieldsRaw
    ? fieldsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const filterLogicRaw = firstString(sp.filterLogic).trim();
  return {
    activeSearch,
    activeFilter,
    listFilter: activeFilter,
    filter: activeFilter,
    filterLogic: filterLogicRaw.length > 0 ? filterLogicRaw : null,
    mode,
    page,
    pageSize,
    bin: firstString(sp.bin) === '1',
    lowStock: firstString(sp.lowStock) === '1',
    state: firstString(sp.state),
    productId: firstString(sp.productId) || undefined,
    cursor,
    sortKeys,
    fields,
    flatParams: address,
  };
}

function clampPageSize(n: number): number {
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE;
  if (n > PAGE_SIZE_CAP) return PAGE_SIZE_CAP;
  return n;
}

function sortedFields(fields: FieldDefinition[]): FieldDefinition[] {
  return [...fields].sort((a, b) => a.displayOrder - b.displayOrder);
}

/**
 * Columns actually drawn in the table. An empty `requested` list means
 * "no explicit projection" → the primary default set. An explicit list
 * (from `?fields=` or a saved view) is honored, with Name always first.
 */
function resolveVisibleColumns(
  allFields: FieldDefinition[],
  requested: string[],
): FieldDefinition[] {
  if (requested.length === 0) return defaultListFields(allFields);

  const byApi = new Map(allFields.map((f) => [f.apiName, f]));
  const out: FieldDefinition[] = [];
  const seen = new Set<string>();

  const nameField = allFields.find(isNameField);
  if (nameField) {
    out.push(nameField);
    seen.add(nameField.apiName);
  }

  for (const apiName of requested) {
    const field = byApi.get(apiName);
    if (!field || seen.has(field.apiName)) continue;
    out.push(field);
    seen.add(field.apiName);
  }
  return out.length > 0 ? out : defaultListFields(allFields);
}

function ListChrome({
  objectKey,
  slug,
  fields,
  ordered,
  defaultColumns,
  view,
  row,
  viewsFailed,
  refusedFilter = false,
  droppedConditions,
  objectLabels,
  lookupOptions,
  canDelete,
  lowStock = false,
  productName,
  stateNotApplied = null,
  exportable = null,
  importHref = null,
  states = [],
  children,
}: {
  exportable?: { query: string; total?: number } | null;
  importHref?: string | null;
  states?: ListStateLink[];
  objectKey: string;
  slug: string;
  fields: FieldDefinition[];
  ordered: FieldDefinition[];
  /** apiNames of the columns shown when neither the URL nor the view names them. */
  defaultColumns: string[];
  view: ViewPreferenceDTO | null;
  /** The default view row, whether the person saved it or not. */
  row: ViewPreferenceDTO | null;
  viewsFailed: boolean;
  /** The filters on screen were refused: there is nothing to save. */
  refusedFilter?: boolean;
  /** The fields of the conditions of the view that were not applied, as a person names them. */
  droppedConditions: string[];
  objectLabels?: ObjectLabelInfo;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  canDelete: boolean;
  lowStock?: boolean;
  /** The product whose orders these are, as the sentence names it. */
  productName?: string | null;
  /** The chosen state, when the filters in use cannot take it. */
  stateNotApplied?: { label: string; href: string } | null;
  children: ReactNode;
}) {
  return (
    <SavedViewProvider view={view}>
    <div className="space-y-5" data-testid="entity-list">
      <EntityListHotkeys />
      <RememberList />
      <PageHeader
        actionsBeside="when-fits"
        title={pluralLabelEs(objectKey, objectLabels)}
        actions={
          <>
            <ListActions
              canDelete={canDelete}
              exportable={exportable}
              importHref={importHref}
              objectKey={objectKey}
              slug={slug}
              fields={fields}
              lookupOptions={lookupOptions}
              objectLabels={objectLabels}
            />
          </>
        }
      />
      {productName ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-text-muted">
          <span>{`Solo los pedidos con ${productName}.`}</span>
          <Link
            href={`/sellium/${slug}`}
            className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline sm:min-h-9"
          >
            Ver todos los pedidos
          </Link>
        </p>
      ) : null}
      {stateNotApplied ? (
        <p role="status" className="flex flex-wrap items-center gap-x-3 text-sm text-status-warning">
          <span>{`No se pudo sumar «${stateNotApplied.label}» a tus filtros: se ven todos los estados.`}</span>
          <Link
            href={stateNotApplied.href}
            className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline sm:min-h-9"
          >
            Quitar el estado
          </Link>
        </p>
      ) : null}
      {lowStock ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-text-muted">
          <span>Solo los productos con stock bajo.</span>
          <Link
            href={`/sellium/${slug}`}
            className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline sm:min-h-9"
          >
            Ver todos los productos
          </Link>
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite">
        Atajos: barra diagonal enfoca la búsqueda; N abre Nuevo.
      </p>

      {/* Find strip lives alone on workspace paper so search + filters
          stay secondary to title/Nuevo. Overflow menus use fixed portals. */}
      <div className="rounded-xl border border-border-subtle bg-surface shadow-card overflow-hidden">
        <div className="relative z-10 border-b border-border-subtle bg-surface-workspace px-4 py-3">
          <Suspense fallback={null}>
            <EntityListClient
              objectKey={objectKey}
              fields={ordered}
              defaultColumns={defaultColumns}
              row={row}
              viewsFailed={viewsFailed}
              refusedFilter={refusedFilter}
              lookupOptions={lookupOptions}
            />
          </Suspense>
          {droppedConditions.length > 0 ? (
            <p role="status" className="mt-2 text-sm text-status-warning">
              {`Tu vista guardada tiene condiciones que no se aplicaron, sobre ${new Intl.ListFormat('es').format(droppedConditions)}.`}
            </p>
          ) : null}
        </div>
        {states.length > 0 ? <ListStates states={states} /> : null}
        <div className="relative z-0 bg-surface">{children}</div>
      </div>
    </div>
    </SavedViewProvider>
  );
}

function EmptyState({
  objectKey,
  objectLabels,
  filtered,
  clearHref,
  grants,
}: {
  grants: readonly string[];
  objectKey: string;
  objectLabels?: ObjectLabelInfo;
  /** A search or a filter is on: the object may well have records. */
  filtered: boolean;
  /** The address without them; null when there is nothing a link would take away. */
  clearHref: string | null;
}) {
  const things = pluralLabelEs(objectKey, objectLabels).toLowerCase();
  const seesAll = seesEveryRecord(objectKey, grants);
  const invite = capabilitiesFromGrants(objectKey, grants).has('create')
    ? `Creá ${seesAll ? 'el primero' : 'uno'} con + Nuevo.`
    : null;
  const detail = filtered ? 'Probá con otra búsqueda o cambiá los filtros.' : invite;
  return (
    <div
      data-testid="entity-list-empty"
      className="flex flex-col items-center justify-center px-4 py-16 text-center"
    >
      <p className="text-lg text-text-muted">
        {filtered
          ? 'No encontramos resultados'
          : seesAll
            ? `Todavía no hay ${things}`
            : `No hay ${things} que puedas ver`}
      </p>
      {detail ? <p className="mt-1 text-sm text-text-subtle">{detail}</p> : null}
      {clearHref ? (
        <Link
          href={clearHref}
          className="mt-4 inline-flex min-h-11 items-center rounded-md border border-border-subtle bg-surface px-4 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-9"
        >
          Quitar búsqueda y filtros
        </Link>
      ) : null}
    </div>
  );
}

/** The size of the address, unless the view (or the platform) already says it. */
function setSize(params: URLSearchParams, key: 'limit' | 'pageSize', pageSize: number, viewSize: number) {
  if (pageSize !== viewSize) params.set(key, String(pageSize));
  else params.delete(key);
}

/**
 * Build the next-page href in cursor mode. The response carries the next
 * cursor in `nextCursor`; we keep every other URL param (filters, q, fields,
 * sort, limit) so paging does not wipe the active view.
 */
function buildCursorHref(
  nextCursor: string,
  pageSize: number,
  otherParams: URLSearchParams,
  viewSize: number,
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('page'); // cursor mode does not use page=
  params.delete('legacy'); // legacy + cursor is a 400
  params.set('cursor', nextCursor);
  setSize(params, 'limit', pageSize, viewSize);
  return `?${params.toString()}`;
}

/**
 * First-page href in cursor mode: same view params, no cursor.
 * Cursor lists are forward-only from the API, so "Anterior" from page 2+
 * returns to the start of the result set (the only previous page we can
 * address without a cursor stack).
 */
function buildCursorFirstPageHref(
  pageSize: number,
  otherParams: URLSearchParams,
  viewSize: number,
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('cursor');
  params.delete('page');
  params.delete('legacy');
  setSize(params, 'limit', pageSize, viewSize);
  const qs = params.toString();
  return qs ? `?${qs}` : '?';
}

/**
 * Build a legacy page href (`?page=N` + `?pageSize=N` + `?legacy=offset`).
 */
function buildLegacyHref(
  otherParams: URLSearchParams,
  page: number,
  pageSize: number,
  viewSize: number,
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('cursor');
  params.set('legacy', 'offset');
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  params.delete('limit');
  setSize(params, 'pageSize', pageSize, viewSize);
  return `?${params.toString()}`;
}

/** The query of `records/export`: the list's filters, search and order, and its columns. */
function exportQuery(
  url: ParsedUrlState,
  sortRejected: boolean,
  ofProduct: { productId?: string },
  columns: FieldDefinition[],
  objectKey: string,
  /** The field written under the name: on screen, so in the file. */
  code: FieldDefinition | undefined,
): string {
  const query = new URLSearchParams(
    buildListQuery({
      q: url.activeSearch || undefined,
      filter: url.listFilter,
      filterLogic: url.filterLogic ?? undefined,
      sort: sortRejected ? undefined : url.sortKeys.length > 0 ? url.sortKeys : ['-createdAt'],
      lowStock: url.lowStock || undefined,
      ...ofProduct,
    }),
  );
  for (const paging of ['page', 'pageSize', 'legacy', 'limit', 'cursor', 'total']) query.delete(paging);
  const shownColumns = withComputed(objectKey, columns, [
    ...(ofProduct.productId ? [PRODUCT_QUANTITY_COLUMN] : []),
    ...computedColumns(objectKey),
  ]).map((column) =>
    'computed' in column
      ? (column.computed.sort ?? column.computed.id)
      : column.field.apiName.replace(/__c$/, ''),
  );
  if (code) shownColumns.splice(1, 0, code.apiName.replace(/__c$/, ''));
  query.set('columns', shownColumns.join(','));
  return query.toString();
}

/** What a count and a list ask, to tell whether one answers for the other. */
function askedOf(
  search: string,
  filter: Record<string, unknown>,
  logic: string | null,
  lowStock: boolean,
): string {
  const conditions = Object.entries(filter).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([search.trim(), conditions, logic, lowStock]);
}

/** The question of the list within the chosen state, when the two can be asked together. */
function inState(url: ParsedUrlState, chosen: ListState | undefined): ParsedUrlState {
  const next = chosen ? withState(url, chosen) : undefined;
  return next ? { ...next, listFilter: next.filter, activeFilter: next.filter } : url;
}

export default async function EntityList({
  objectKey,
  slug,
  searchParams,
  canRead = true,
  grants = [],
  canDelete = true,
}: EntityListProps) {
  // Parse URL state (cheap), then schema + view + records in parallel; the records wait for the
  // view, which says their filters, order and page size where the URL says nothing.
  const address = await readAddress(searchParams);
  const asked = readUrlState(address);

  if (asked.bin) {
    // Called as a function (not mounted as an element): the bin is a server render of this list.
    return RecycleBin({
      objectKey,
      slug,
      page: asked.page,
      pageSize: asked.pageSize,
      viewParams: address,
      objectLabels: await resolveObjectLabelInfo(objectKey),
      canDelete,
    });
  }

  // Only orders are listed by the lines they hold.
  const ofProduct = asked.productId && isSqlOrderApiName(objectKey) ? { productId: asked.productId } : {};

  // A view that could not be read is said: listing without it in silence would pass for it.
  const viewsLoad = listViewPreferences(objectKey).then(
    (views) => ({ row: views.find((v) => v.isDefault) ?? null, failed: false }),
    (err: unknown) => {
      if (typeof (err as { digest?: unknown })?.digest === 'string') throw err;
      return { row: null, failed: true };
    },
  ).then((saved) => ({ ...saved, ...appliedView(saved.row) }));

  // Track any backend rejection of the requested sort. If both the
  // primary and the legacy-offset attempts reject, the page still
  // renders with an unsorted fallback AND a non-modal toast surfaces
  // the failure to the user.
  // The rejection travels as a value next to the list result (no mutation of
  // an outer variable from inside the `.catch` callbacks).
  type ListOutcome<R> = { result: R; rejected: boolean; badFilter?: boolean };

  const list = (asked: ParsedUrlState, chosen: ListState | undefined) => {
    const url = inState(asked, chosen);
    // The implicit default `-createdAt` counts as a user-visible request.
    const requestedSort = url.sortKeys.length > 0 ? url.sortKeys : ['-createdAt'];
    return listRecords({
      apiName: objectKey,
      // Offset mode (default, S32): page + pageSize (+ total). Cursor mode
      // (search or cursor in the URL): limit + cursor.
      ...(url.mode === 'legacy'
        ? { page: url.page, pageSize: url.pageSize, legacy: 'offset' as const }
        : { limit: url.pageSize, cursor: url.cursor }),
      q: url.activeSearch || undefined,
      sort: requestedSort,
      filter: url.listFilter,
      filterLogic: url.filterLogic ?? undefined,
      lowStock: url.lowStock || undefined,
      ...ofProduct,
    }).then((value) => ({ result: value, rejected: false }) as ListOutcome<typeof value>)
    .catch(async (err: unknown) => {
      // Said as such, with the way out: retrying cannot make a wrong condition right.
      if (isFilterError(err)) {
        return {
          result: { items: [] as never[], page: 1, pageSize: url.pageSize, total: 0 },
          rejected: false,
          badFilter: true,
        };
      }
      // Fallback when the backend rejects the sort key. Other errors
      // propagate so the error boundary can handle them. The fallback
      // strips the sort keys so the table still renders and we surface
      // the rejection via the SortFeedback client toast.
      if (isInvalidSortKey(err)) {
        const fallback = await listRecords({
          apiName: objectKey,
          ...(url.mode === 'legacy'
            ? { page: url.page, pageSize: url.pageSize, legacy: 'offset' as const }
            : { limit: url.pageSize, cursor: url.cursor }),
          q: url.activeSearch || undefined,
          filter: url.listFilter,
          filterLogic: url.filterLogic ?? undefined,
          lowStock: url.lowStock || undefined,
          ...ofProduct,
        }).catch((retryError: unknown) => {
          // Only a second sort rejection renders an empty table: a failed load is not an empty list.
          if (!isInvalidSortKey(retryError)) throw retryError;
          const placeholder =
            url.mode === 'legacy'
              ? { items: [] as never[], page: url.page, pageSize: url.pageSize, total: 0 }
              : { items: [] as never[], page: 1, pageSize: url.pageSize, total: 0 };
          return placeholder;
        });
        return { result: fallback, rejected: true };
      }
      // Only the cursor page (search, `q`) can emit CURSOR_UNSTABLE_SORT: a
      // non-indexed column cannot be a cursor sort key. The offset envelope
      // ignores `q`, so retry on the cursor page WITHOUT the sort (search keeps
      // working) and surface the rejection through the SortFeedback toast.
      if (isCursorUnstableSort(err) && url.mode === 'cursor') {
        return {
          result: await listRecords({
            apiName: objectKey,
            limit: url.pageSize,
            cursor: url.cursor,
            q: url.activeSearch || undefined,
            filter: url.listFilter,
            filterLogic: url.filterLogic ?? undefined,
            lowStock: url.lowStock || undefined,
            ...ofProduct,
          }),
          rejected: true,
        };
      }
      throw err;
    });
  };

  const fieldsLoad = listFields(objectKey);
  // The states are of fields the person reads; the chosen one is part of the list's question.
  const statesLoad = fieldsLoad.then((loaded) =>
    listStates(
      objectKey,
      loaded.filter((f) => fieldCapabilitiesFromGrants(objectKey, f.apiName, grants).canRead),
    ),
  );
  const [fields, saved, { listed, states, chosen }, objectLabels] = await Promise.all([
    fieldsLoad,
    viewsLoad,
    Promise.all([viewsLoad, statesLoad]).then(async ([{ view }, states]) => {
      const url = readUrlState(address, effectiveParams(address, view));
      const chosen = states.find((s) => s.id === url.state);
      return { states, chosen, listed: await list(url, chosen) };
    }),
    resolveObjectLabelInfo(objectKey),
  ]);
  const { view } = saved;
  let url = readUrlState(address, effectiveParams(address, view));
  const viewSize = view?.pageSize ?? DEFAULT_PAGE_SIZE;
  const droppedConditions = speaksOfFilters(address)
    ? []
    : [
        ...new Set(
          (view?.droppedFilters ?? []).map((name) => {
            // Never the name of a field the person may not read.
            const found = fields.find(
              (f) =>
                fieldBaseName(f.apiName) === fieldBaseName(name) &&
                fieldCapabilitiesFromGrants(objectKey, f.apiName, grants).canRead,
            );
            return found
              ? `«${columnLabel(objectKey, found.apiName) ?? displayFieldLabel(found)}»`
              : 'un campo que no existe o no podés ver';
          }),
        ),
      ];

  // Past the end (rows went away, an old or a typed address): the last page there is.
  let answered = listed;
  const first = answered.result;
  if (!answered.badFilter && first.items.length === 0) {
    const again = isCursorEnvelope(first)
      ? url.cursor
        ? { ...url, cursor: undefined, mode: url.activeSearch.trim() ? ('cursor' as const) : ('legacy' as const), page: 1 }
        : null
      : url.page > 1 && first.total > 0
        ? { ...url, page: Math.ceil(first.total / url.pageSize) }
        : null;
    if (again) {
      url = again;
      answered = await list(again, chosen);
    }
  }
  const { result, rejected: sortRejected, badFilter } = answered;

  const readableFields = fields.filter(
    (f) => !isNeverShown(f) && fieldCapabilitiesFromGrants(objectKey, f.apiName, grants).canRead,
  );
  const ordered = sortedFields(readableFields);
  // Without a view of their own, what the old one showed is still how the list starts.
  const profile = listProfile(objectKey);
  const codeField = readableFields.find((f) => fieldBaseName(f.apiName) === profile?.code);
  const startColumns = resolveVisibleColumns(readableFields, saved.columns);
  // Nobody chose the columns: the code goes under the name and leaves its place empty.
  const defaultColumnFields =
    saved.columns.length > 0 ? startColumns : startColumns.filter((f) => f !== codeField);
  const defaultColumns = defaultColumnFields.map((f) => f.apiName);
  const columns = url.fields.length > 0 ? resolveVisibleColumns(readableFields, url.fields) : defaultColumnFields;
  const rowDisabled = !canRead;
  const code = codeField && !columns.includes(codeField) ? codeField : undefined;

  // Hydrate lookup options only for the visible columns (not the
  // full field set). Passing the full set would force a waterfall
  // of N lookup-target fetches even when most fields are hidden by
  // the current ?fields= selection (dominant first-paint cost on
  // objects with many lookup fields). Columns toggled on later stay
  // cold until the next render. The skeleton (EntityListSkeleton)
  // paints a representative header + 3 rows in the meantime.
  // A reference the list is filtered by is named too, though its column may be hidden.
  const filteredBy = readableFields.filter((f) => f.kind === 'lookup' && url.activeFilter[f.apiName]);
  const lookupOptions = await hydrateLookupFieldOptions(
    [...columns, ...filteredBy.filter((f) => !columns.includes(f))],
    filteredBy.length > 0
      ? [
          ...result.items,
          ...filteredBy.flatMap((f) =>
            url.activeFilter[f.apiName].split(',').map((value) => ({ data: { [f.apiName]: value } })),
          ),
        ]
      : result.items,
  );
  // The phone card says some references though their column is hidden: only those the page holds,
  // and apart, so the filter panel still loads its options when the field is picked.
  const cardOnly = readableFields.filter(
    (f) =>
      profile?.card.meta.includes(f.apiName) &&
      !columns.includes(f) &&
      !filteredBy.includes(f) &&
      result.items.some((r) => r.data?.[f.apiName]),
  );
  const cardOptions =
    cardOnly.length > 0
      ? { ...lookupOptions, ...(await hydrateLookupFieldOptions(cardOnly, result.items)) }
      : lookupOptions;
  const productName = ofProduct.productId
    ? await getRecord({ apiName: 'Product', recordId: ofProduct.productId })
        .then((record) => `«${recordName(record)}»`)
        .catch(() => 'un producto')
    : null;

  // SortFeedback client toast (mounted as a sibling). The RSC cannot call
  // useToast itself. Render is null when there is no rejection — layout stays put.
  const sortBanner = sortRejected ? <SortFeedback objectApiName={objectKey} /> : null;

  const empty = result.items.length === 0;
  const viewFilters = view !== null && fromViewFilters(view.filters).clauses.length > 0;
  // A state that cannot be asked together with the filters is not applied, and it is said.
  const applied = chosen && withState(url, chosen) ? chosen : undefined;
  const notApplied = chosen && !applied ? chosen.label : null;
  const withoutState = new URLSearchParams(address);
  for (const key of ['state', 'page', 'cursor']) withoutState.delete(key);
  const clearable =
    Boolean(url.activeSearch) || Boolean(applied) || Boolean(productName) || Object.keys(url.listFilter).length > 0;
  // Each state's own count, asked like the list: its search and filters, one row.
  const stateLinks: ListStateLink[] = [];
  // The one of those counts that asks what the rows on screen ask, if any and if it was read.
  let countedRows: number | undefined;
  if (states.length > 0 && !badFilter) {
    // A link of the Panel lists without the view's filters: the other states keep it so.
    const keepsViewOut = address.get('lowStock') === '1' && view !== null && view.filters.clauses.length > 0;
    const all: Array<ListState | null> = [null, ...states];
    const offered = all.flatMap((state) => {
      const question = state ? withState(url, state) : url;
      if (!question) return [];
      // «Stock bajo» reached from the Panel is the one chosen; the others leave it.
      const base = { ...question, lowStock: Boolean(state?.lowStock) };
      return [{ state, question: base }];
    });
    const counts = await Promise.all(
      offered.map(async ({ question }) => {
        try {
          return await countRecords({
            apiName: objectKey,
            q: question.activeSearch || undefined,
            filter: question.filter,
            filterLogic: question.filterLogic ?? undefined,
            lowStock: question.lowStock || undefined,
            ...ofProduct,
          });
        } catch {
          // Unknown, never zero.
          return null;
        }
      }),
    );
    const listedNow = inState(url, chosen);
    const rowsAsk = askedOf(listedNow.activeSearch, listedNow.listFilter, listedNow.filterLogic, listedNow.lowStock);
    offered.forEach(({ state, question }, i) => {
      if (askedOf(question.activeSearch, question.filter, question.filterLogic, question.lowStock) === rowsAsk) {
        countedRows = counts[i] ?? undefined;
      }
      const query = new URLSearchParams(address);
      for (const key of ['state', 'lowStock', 'page', 'cursor']) query.delete(key);
      if (state) query.set('state', state.id);
      if (keepsViewOut) query.set('filters', 'none');
      const chosenId = url.lowStock ? (states.find((s) => s.lowStock)?.id ?? '') : (applied?.id ?? '');
      stateLinks.push({
        id: state?.id ?? 'all',
        label: state?.label ?? 'Todos',
        dot: state?.dot,
        // The states of the field, then what is not one of them.
        separated: state !== null && state === states.find((s) => !s.needs.includes('status')),
        href: query.size > 0 ? `/sellium/${slug}?${query}` : `/sellium/${slug}`,
        count: counts[i],
        current: (state?.id ?? '') === chosenId,
      });
    });
  }
  const chrome = {
    objectKey,
    slug,
    fields,
    ordered,
    defaultColumns,
    view,
    row: saved.row,
    viewsFailed: saved.failed,
    refusedFilter: badFilter,
    droppedConditions,
    objectLabels,
    lookupOptions,
    canDelete,
    lowStock: url.lowStock,
    productName,
    stateNotApplied: notApplied
      ? { label: notApplied, href: `/sellium/${slug}${withoutState.size > 0 ? `?${withoutState}` : ''}` }
      : null,
    importHref:
      profile?.imports && grants.includes(IMPORT_GRANT) ? `/sellium/${slug}/import` : null,
  };
  // «Exportar»: the list's own question (never its page), with the columns it shows.
  const exportable =
    profile?.exports && grants.includes(EXPORT_GRANT) && !badFilter
      ? {
          total: result.total,
          query: exportQuery(inState(url, chosen), sortRejected, ofProduct, columns, objectKey, code),
        }
      : null;

  // The address without the conditions at fault.
  let refused: { detail: string; action: string; href: string } | null = null;
  if (badFilter) {
    const shown = effectiveParams(address, view);
    const { kept, action, detail } = conditionsAtFault(parseFilters(shown), [
      ...readableFields,
      ...computedFilterFields(objectKey, readableFields, Boolean(ofProduct.productId)),
    ]);
    for (const key of [...shown.keys()]) {
      if (key.startsWith('filter[') || ['filterLogic', 'cursor', 'page'].includes(key)) shown.delete(key);
    }
    for (const c of kept) shown.append(filterParamKey(c.field, c.operator), String(c.value));
    refused = { detail, action, href: `?${addressOf(shown, view)}` };
  }

  const nameColumn = columns.find(isNameField) ?? columns[0];
  const shown = withComputed(objectKey, columns, [
    ...(ofProduct.productId ? [PRODUCT_QUANTITY_COLUMN] : []),
    ...computedColumns(objectKey),
  ]);
  const itemCount = result.items.length;
  // The response envelope decides the pager: offset rows carry page/total,
  // cursor rows (search) carry nextCursor.
  const paginationMode: 'cursor' | 'legacy' = isCursorEnvelope(result)
    ? 'cursor'
    : 'legacy';
  const legacyPage =
    paginationMode === 'legacy' && !isCursorEnvelope(result)
      ? (result as RecordListOffsetEnvelope).page
      : url.page;

  // Pagination wiring — build the prev/next hrefs from the envelope.
  // Carry the active view (filters / q / fields / sort) so paging never
  // resets what the operator already narrowed.
  let prevHref: string | null;
  let nextHref: string | null;
  let totalPages: number | undefined;
  let totalCount: number | undefined;
  if (isCursorEnvelope(result)) {
    totalCount = countedRows;
    const cursorEnv: RecordListCursorEnvelope = result;
    const viewParams = url.flatParams;
    prevHref = url.cursor
      ? buildCursorFirstPageHref(url.pageSize, viewParams, viewSize)
      : null;
    nextHref = cursorEnv.nextCursor
      ? buildCursorHref(cursorEnv.nextCursor, url.pageSize, viewParams, viewSize)
      : null;
  } else {
    const offsetEnv: RecordListOffsetEnvelope = result;
    totalPages = Math.max(1, Math.ceil(offsetEnv.total / offsetEnv.pageSize));
    totalCount = offsetEnv.total;
    const viewParams = url.flatParams;
    prevHref =
      legacyPage > 1
        ? buildLegacyHref(viewParams, legacyPage - 1, url.pageSize, viewSize)
        : null;
    nextHref =
      legacyPage < totalPages
        ? buildLegacyHref(viewParams, legacyPage + 1, url.pageSize, viewSize)
        : null;
  }

  return (
    <>
      {sortBanner}
      <ListChrome {...chrome} exportable={exportable} states={stateLinks}>
        {refused ? (
          <SectionMessage
            alert
            testId="entity-list-bad-filter"
            title="No se pudo aplicar el filtro"
            detail={refused.detail}
            action={
              <Link href={refused.href} className={SECTION_BUTTON}>
                {refused.action}
              </Link>
            }
          />
        ) : empty ? (
          <EmptyState
            grants={grants}
            objectKey={objectKey}
            objectLabels={objectLabels}
            filtered={Boolean(productName) || url.lowStock || Boolean(applied) || Boolean(url.activeSearch) || Object.keys(url.listFilter).length > 0}
            // Leaving the address clears them; a saved view's own filters are told to stay out.
            clearHref={clearable ? `/sellium/${slug}${viewFilters ? '?filters=none' : ''}` : null}
          />
        ) : (
          <>
            <EntityListBulkTable
              objectKey={objectKey}
              chosenColumns={url.fields.length > 0 || saved.columns.length > 0}
              columns={shown.map((column) => {
                if ('computed' in column) {
                  const { id, label, align, width, sort } = column.computed;
                  return {
                    key: id,
                    label,
                    align,
                    width,
                    sort: sort ? { objectApiName: objectKey, fieldApiName: sort } : undefined,
                  };
                }
                const { field } = column;
                return {
                  key: field.id,
                  label: columnLabel(objectKey, field.apiName) ?? displayFieldLabel(field),
                  sort: { objectApiName: objectKey, fieldApiName: field.apiName },
                  ...columnLayout(field, nameColumn?.id === field.id),
                  // An order is named by its number: short, so the counted columns have their room.
                  ...(nameColumn?.id === field.id && columnLabel(objectKey, field.apiName) ? { minWidth: 150 } : {}),
                };
              })}
              rows={result.items.map((record) => {
                const summary = cardSummary(objectKey, record, readableFields, cardOptions);
                const title = String(record.data?.[nameColumn?.apiName ?? 'Name'] ?? '');
                return {
                  record,
                  card: summary
                    ? { ...summary, href: `/sellium/${slug}/${record.id}`, name: title, nameClass: nameType(title) }
                    : undefined,
                  disabled: rowDisabled,
                  disabledTitle: rowDisabled ? UNREADABLE_ROW_TITLE : undefined,
                  actions: (
                    <EntityListRowActions
                      objectKey={objectKey}
                      slug={slug}
                      fields={fields}
                      record={record}
                      lookupOptions={lookupOptions}
                      objectLabels={objectLabels}
                    />
                  ),
                  cells: shown.map((column) => {
                    if ('computed' in column) return { content: column.computed.render(record) };
                    const { field } = column;
                    const content = renderCellValue(record, field, lookupOptions, objectKey);
                    if (nameColumn?.id !== field.id) return { content, empty: content === '—' };
                    const primaryValue = String(record?.data?.[field.apiName] ?? '');
                    const under = code ? String(record.data?.[code.apiName.replace(/__c$/, '')] ?? '') : '';
                    return {
                      content: (
                        <>
                          <Link
                            href={`/sellium/${slug}/${record.id}`}
                            className={`block truncate text-primary hover:underline ${nameType(primaryValue)}`}
                          >
                            {content}
                          </Link>
                          {under ? (
                            <span className="block truncate font-mono text-xs text-text-muted">{under}</span>
                          ) : null}
                        </>
                      ),
                    };
                  }),
                };
              })}
            />
            <Pagination
              apiName={objectKey}
              prevHref={prevHref}
              nextHref={nextHref}
              itemCount={itemCount}
              pageSize={url.pageSize}
              mode={paginationMode}
              currentPage={legacyPage}
              totalPages={totalPages}
              total={totalCount}
            />
          </>
        )}
      </ListChrome>
    </>
  );
}
