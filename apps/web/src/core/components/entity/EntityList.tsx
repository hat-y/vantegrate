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
// PR3b wiring (design #748 §4, §5):
//   • Server-side GET /api/objects/:apiName/views on mount resolves the
//     signed-in user's default view preference.
//   • The toolbar receives `renderColumnTrigger` + `renderViewIndicator`
//     callbacks so the popover + indicator live as siblings of the toolbar
//     (REQ-FE-COL-001, REQ-FE-VIEW-004).
//   • URL-vs-view merge precedence (carry-forward #7): server-resolved view
//     is the baseline; URL overrides apply LAST per field.
//
// URL state: page, limit, cursor, sort, filter[<apiName>__<op>], q.
// NEVER branches on objectKey for behavior — only plural labels for chrome.
// ---------------------------------------------------------------------------

// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to EntityListToolbar; PR5a does not own this debt.
import React, { Suspense, type ReactNode } from 'react';
import Link from 'next/link';
import {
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
import StatusBadge from '@/core/components/ui/StatusBadge';
import PageHeader from '@/core/components/ui/PageHeader';
import CreateEntityButton from './CreateEntityButton';
import EntityListRowActions from './EntityListRowActions';
import FieldView from './FieldView';
import Pagination from './Pagination';
import EntityListClient from './EntityListClient';
import EntityListBulkTable, { type EntityListColumn } from './EntityListBulkTable';
import EntityListHotkeys from './EntityListHotkeys';
import {
  displayFieldLabel,
  pluralLabelEs,
  type ObjectLabelInfo,
} from '@/core/lib/registry/entityLabels';
import { resolveObjectLabelInfo } from '@/core/lib/registry/objectLabels';
import { statusVariant } from '@/core/components/ui/statusVariant';
import {
  labelForPicklistValue,
  listLabelForPicklistValue,
} from '@/core/lib/registry/picklistLabels';
import {
  MONEY_CENTS_FIELDS,
  defaultListFields,
  fieldBaseName,
} from '@/core/lib/registry/defaultListColumns';
import { listViewPreferences } from '@/core/lib/viewPreferencesClient';
import { looksLikeOrderReference } from '@/core/lib/registry/looksLikeOrderReference';
import { clauseToListFilterEntry } from '@/core/lib/filterOperators';
import { fromViewFilters } from '@/core/lib/filterLogic';
import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';
import { scalarCellValue, lineQtyByLookupId } from '@/core/lib/registry/relatedListValues';
import SortFeedback from './SortFeedback';
import Picture from '@/core/modules/pictures/components/Picture';
import { neverTypedFields } from '@/core/lib/registry/recordLockedFields';
import RecycleBin from './RecycleBin';
import { columnLabel, computedColumns, type ComputedColumn } from '@/core/lib/registry/computedColumns';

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
  /** Effective cursor (cursor only). */
  cursor: string | undefined;
  /** Effective sort (string[]). */
  sortKeys: string[];
  /** Effective fields (CSV). */
  fields: string[];
  /** Raw searchParams as flat keys for downstream propagation. */
  flatParams: URLSearchParams;
}

async function readUrlState(
  searchParams: Promise<Record<string, string | string[] | undefined>> | undefined,
): Promise<ParsedUrlState> {
  const empty: ParsedUrlState = {
    activeSearch: '',
    activeFilter: {},
    listFilter: {},
    filterLogic: null,
    mode: 'legacy',
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    bin: false,
    lowStock: false,
    cursor: undefined,
    sortKeys: [],
    fields: [],
    flatParams: new URLSearchParams(),
  };
  if (!searchParams) return empty;
  const sp = await searchParams;
  const flat = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === 'string') flat.set(k, v);
    else if (Array.isArray(v)) flat.set(k, v.join(','));
  }
  const limitRaw = firstString(sp.limit);
  const pageSizeRaw = firstString(sp.pageSize);
  const pageRaw = firstString(sp.page);
  const pageSize = clampPageSize(parseInt(limitRaw || pageSizeRaw, 10) || DEFAULT_PAGE_SIZE);
  const page = parseInt(pageRaw, 10) || 1;
  const cursor = firstString(sp.cursor) || undefined;
  const activeSearch = firstString(sp.q);
  const mode: 'cursor' | 'legacy' = cursor || activeSearch.trim() ? 'cursor' : 'legacy';
  const activeFilter: Record<string, string> = {};
  for (const [key, raw] of Object.entries(sp)) {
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
    filterLogic: filterLogicRaw.length > 0 ? filterLogicRaw : null,
    mode,
    page,
    pageSize,
    bin: firstString(sp.bin) === '1',
    lowStock: firstString(sp.lowStock) === '1',
    cursor,
    sortKeys,
    fields,
    flatParams: flat,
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

function isNameField(field: FieldDefinition): boolean {
  return field.apiName === 'Name' || field.apiName === 'name';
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

function renderCellValue(
  record: RecordEnvelope,
  field: FieldDefinition,
  lookupOptions: Record<string, Array<{ value: string; label: string }>> | undefined,
  /** Code written before an amount; empty when the currency has its own column. */
  currency: string,
): ReactNode {
  const value = scalarCellValue(record, field.apiName, field.kind);
  if (value == null || value === '') return '—';
  if (field.kind === 'lookup' || lookupOptions?.[field.apiName] != null) {
    return (
      <div className="truncate [&>span]:max-w-full [&>span]:flex-nowrap">
        <FieldView
          field={field}
          value={value}
          lookupOptions={lookupOptions}
          lookupQty={lineQtyByLookupId(record, field.apiName)}
        />
      </div>
    );
  }
  if (field.kind === 'number') {
    return (
      <>
        {currency && MONEY_CENTS_FIELDS.has(field.apiName) ? `${currency} ` : null}
        <FieldView field={field} value={value} />
      </>
    );
  }
  if (field.apiName === 'status' || field.apiName === 'Status') {
    const status = String(value);
    return (
      <StatusBadge status={statusVariant(status)}>
        {labelForPicklistValue(field, value)}
      </StatusBadge>
    );
  }
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  const text =
    field.kind === 'picklist' ? listLabelForPicklistValue(field, value) : String(value);
  return (
    <span className="block truncate" title={text}>
      {text}
    </span>
  );
}

/** The main picture, small, beside the name of a record that has pictures to show. */
function withThumbnail(record: RecordEnvelope, name: string, link: ReactNode): ReactNode {
  if (!record.pictures) return link;
  const [main] = record.pictures;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {main ? (
        <Picture id={main} alt={`Foto de ${name}`} side={32} className="size-8 shrink-0 rounded" />
      ) : (
        <span aria-hidden="true" data-testid="picture-empty" className="size-8 shrink-0 rounded bg-surface-alt" />
      )}
      <span className="min-w-0 flex-1">{link}</span>
    </span>
  );
}

function columnLayout(
  field: FieldDefinition,
  isName: boolean,
): Pick<EntityListColumn, 'align' | 'width' | 'minWidth' | 'role'> {
  if (isName) return { role: 'name', minWidth: 220 };
  if (fieldBaseName(field.apiName) === 'status') return { role: 'status', width: 130 };
  if (field.kind === 'number') {
    return { align: 'right', width: MONEY_CENTS_FIELDS.has(field.apiName) ? 170 : 120 };
  }
  if (field.kind === 'picklist' || field.kind === 'boolean' || field.kind === 'date') {
    return { width: 130 };
  }
  const maxLength = (field.config as { maxLength?: number } | null)?.maxLength;
  if (field.kind === 'text' && /e-?mail|correo/i.test(field.apiName)) return { width: 260 };
  // Codes and phones keep a fixed width so names get the room.
  if (field.kind === 'text' && maxLength && maxLength <= 60) return { width: 160 };
  return { minWidth: 150 };
}

type ListColumn = { field: FieldDefinition } | { computed: ComputedColumn };

/** The field columns with the object's computed ones; with any of those, the status goes last. */
function withComputed(objectKey: string, fields: FieldDefinition[]): ListColumn[] {
  const computed = computedColumns(objectKey);
  const plain = fields.map((field): ListColumn => ({ field }));
  if (computed.length === 0) return plain;
  const isStatus = (c: ListColumn) => 'field' in c && fieldBaseName(c.field.apiName) === 'status';
  return [
    ...plain.filter((c) => !isStatus(c)),
    ...computed.map((c): ListColumn => ({ computed: c })),
    ...plain.filter(isStatus),
  ];
}

function ListChrome({
  objectKey,
  slug,
  fields,
  ordered,
  defaultColumns,
  viewId,
  baselineView,
  objectLabels,
  lookupOptions,
  canDelete,
  lowStock = false,
  children,
}: {
  objectKey: string;
  slug: string;
  fields: FieldDefinition[];
  ordered: FieldDefinition[];
  /** apiNames of the columns shown when the URL has no `?fields=`. */
  defaultColumns: string[];
  viewId: string | null;
  baselineView: import('@/core/types/viewPreferences').ViewPreferenceDTO | null;
  objectLabels?: ObjectLabelInfo;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  canDelete: boolean;
  lowStock?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-5" data-testid="entity-list">
      <EntityListHotkeys />
      <PageHeader
        title={pluralLabelEs(objectKey, objectLabels)}
        actions={
          <>
            {canDelete ? (
              <Link
                href="?bin=1"
                data-testid="recycle-bin-link"
                className="inline-flex h-11 items-center rounded-md border border-border-subtle bg-surface px-3 text-sm font-semibold text-text-main hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-9"
              >
                Papelera de reciclaje
              </Link>
            ) : null}
            <CreateEntityButton
              objectKey={objectKey}
              slug={slug}
              fields={fields}
              lookupOptions={lookupOptions}
              objectLabels={objectLabels}
            />
          </>
        }
      />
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
              viewId={viewId}
              baselineView={baselineView}
              lookupOptions={lookupOptions}
            />
          </Suspense>
        </div>
        <div className="relative z-0 bg-surface">{children}</div>
      </div>
    </div>
  );
}

function EmptyState({
  objectKey,
  slug,
  fields,
  ordered,
  defaultColumns,
  viewId,
  baselineView,
  objectLabels,
  lookupOptions,
  canDelete,
  filtered,
  clearable,
  lowStock,
}: {
  objectKey: string;
  slug: string;
  fields: FieldDefinition[];
  ordered: FieldDefinition[];
  defaultColumns: string[];
  viewId: string | null;
  baselineView: import('@/core/types/viewPreferences').ViewPreferenceDTO | null;
  objectLabels?: ObjectLabelInfo;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  canDelete: boolean;
  /** A search or a filter is on: the object may well have records. */
  filtered: boolean;
  /** The filters are in the URL: leaving it clears them. A saved view would bring its own back. */
  clearable: boolean;
  lowStock: boolean;
}) {
  return (
    <ListChrome
      objectKey={objectKey}
      slug={slug}
      fields={fields}
      ordered={ordered}
      defaultColumns={defaultColumns}
      viewId={viewId}
      baselineView={baselineView}
      objectLabels={objectLabels}
      lookupOptions={lookupOptions}
      canDelete={canDelete}
      lowStock={lowStock}
    >
      <div
        data-testid="entity-list-empty"
        className="flex flex-col items-center justify-center px-4 py-16 text-center"
      >
        <p className="text-lg text-text-muted">
          {filtered
            ? 'No encontramos resultados'
            : `Todavía no hay ${pluralLabelEs(objectKey, objectLabels).toLowerCase()}`}
        </p>
        <p className="mt-1 text-sm text-text-subtle">
          {filtered ? 'Probá con otra búsqueda o cambiá los filtros.' : 'Creá el primero con + Nuevo.'}
        </p>
        {clearable ? (
          <Link
            href={`/sellium/${slug}`}
            className="mt-4 inline-flex min-h-11 items-center rounded-md border border-border-subtle bg-surface px-4 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-9"
          >
            Quitar búsqueda y filtros
          </Link>
        ) : null}
      </div>
    </ListChrome>
  );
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
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('page'); // cursor mode does not use page=
  params.delete('legacy'); // legacy + cursor is a 400
  params.set('cursor', nextCursor);
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set('limit', String(pageSize));
  else params.delete('limit');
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
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('cursor');
  params.delete('page');
  params.delete('legacy');
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set('limit', String(pageSize));
  else params.delete('limit');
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
): string {
  const params = new URLSearchParams(otherParams);
  params.delete('cursor');
  params.set('legacy', 'offset');
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set('pageSize', String(pageSize));
  else params.delete('pageSize');
  params.delete('limit');
  return `?${params.toString()}`;
}

/**
 * Resolve the user's saved view + URL overrides into the effective list
 * state. Precedence (locked — design #748 §5 + spec #744 §5.7 OQ-4):
 *   1. Server-resolved view is the baseline.
 *   2. URL searchParams are explicit overrides applied LAST per field.
 *
 * When the URL carries no view-related keys (the default share-URL case),
 * the resolved state is identical to the view. When the URL does carry
 * keys, those keys win.
 */
function resolveViewState(
  url: ParsedUrlState,
  baselineView: import('@/core/types/viewPreferences').ViewPreferenceDTO | null,
): {
  fields: string[];
  sortKeys: string[];
  pageSize: number;
  filters: Record<string, unknown>;
  filterLogic: string | null;
  activeSearch: string;
} {
  // Filters: union of view + URL, with URL keys winning for shared fields.
  // View clauses may arrive as a tree or flat array; flatten for listRecords.
  const filterMap: Record<string, unknown> = {};
  let viewLogic: string | null = null;
  if (baselineView) {
    const fromView = fromViewFilters(baselineView.filters);
    viewLogic = fromView.filterLogic;
    for (const f of fromView.clauses) {
      const entry = clauseToListFilterEntry(f);
      if (entry) filterMap[entry.key] = entry.value;
    }
  }
  for (const [key, value] of Object.entries(url.listFilter)) {
    filterMap[key] = value;
  }

  // Sort: URL wins if present.
  const sortKeys =
    url.sortKeys.length > 0
      ? url.sortKeys
      : baselineView
        ? baselineView.sort.map((k) => (k.direction === 'desc' ? `-${k.field}` : k.field))
        : [];

  // Page size: URL wins if non-default.
  const pageSize =
    url.pageSize !== DEFAULT_PAGE_SIZE
      ? url.pageSize
      : baselineView?.pageSize ?? DEFAULT_PAGE_SIZE;

  // Fields: URL wins if present, otherwise view's columns (with Name forced).
  const fields =
    url.fields.length > 0
      ? url.fields
      : baselineView && baselineView.columns.length > 0
        ? baselineView.columns
        : [];

  // filterLogic: URL wins when present; else view-derived (only if URL has no
  // filter overrides that would invalidate ordinals — URL filters alone use
  // URL logic).
  const urlHasFilters = Object.keys(url.listFilter).length > 0;
  const filterLogic = url.filterLogic
    ? url.filterLogic
    : urlHasFilters
      ? null
      : viewLogic;

  return {
    fields,
    sortKeys,
    pageSize,
    filters: filterMap,
    filterLogic,
    activeSearch: url.activeSearch,
  };
}


export default async function EntityList({
  objectKey,
  slug,
  searchParams,
  canRead = true,
  grants = [],
  canDelete = true,
}: EntityListProps) {
  // Parse URL state (cheap), then schema + records + view preferences in
  // parallel. listViewPreferences tolerates 404 (returns []) — the toolbar's
  // auto-save flow will POST a fresh view on the user's first action.
  const url = await readUrlState(searchParams);

  if (url.bin) {
    // Called as a function (not mounted as an element): the bin is a server render of this list.
    return RecycleBin({
      objectKey,
      slug,
      page: url.page,
      pageSize: url.pageSize,
      viewParams: url.flatParams,
      objectLabels: await resolveObjectLabelInfo(objectKey),
      canDelete,
    });
  }

  // Surface the requested sort keys so the SortFeedback client component
  // can toast a clear error if the backend rejects them. The implicit
  // default `-createdAt` counts as a user-visible request.
  const requestedSort = url.sortKeys.length > 0 ? url.sortKeys : ['-createdAt'];

  // Track any backend rejection of the requested sort. If both the
  // primary and the legacy-offset attempts reject, the page still
  // renders with an unsorted fallback AND a non-modal toast surfaces
  // the failure to the user.
  // The rejection travels as a value next to the list result (no mutation of
  // an outer variable from inside the `.catch` callbacks).
  type ListOutcome<R> = { result: R; rejected: boolean };

  const [fields, listed, views, objectLabels] = await Promise.all([
    listFields(objectKey),
    listRecords({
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
    }).then((value) => ({ result: value, rejected: false }) as ListOutcome<typeof value>)
    .catch(async (err: unknown) => {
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
          }),
          rejected: true,
        };
      }
      throw err;
    }),
    listViewPreferences(objectKey).catch(() => []),
    resolveObjectLabelInfo(objectKey),
  ]);

  const { result, rejected: sortRejected } = listed;
  const baselineView = views.find((v) => v.isDefault) ?? null;
  const viewId = baselineView?.id ?? null;
  const resolved = resolveViewState(url, baselineView);

  const neverTyped = neverTypedFields(objectKey);
  const readableFields = fields.filter(
    (f) => !neverTyped.has(f.apiName) && fieldCapabilitiesFromGrants(objectKey, f.apiName, grants).canRead,
  );
  const ordered = sortedFields(readableFields);
  const defaultColumnFields = defaultListFields(readableFields);
  const defaultColumns = defaultColumnFields.map((f) => f.apiName);
  const columns = resolveVisibleColumns(readableFields, resolved.fields);
  const rowDisabled = !canRead;

  // Hydrate lookup options only for the visible columns (not the
  // full field set). Passing the full set would force a waterfall
  // of N lookup-target fetches even when most fields are hidden by
  // the current ?fields= selection (dominant first-paint cost on
  // objects with many lookup fields). Columns toggled on later stay
  // cold until the next render. The skeleton (EntityListSkeleton)
  // paints a representative header + 3 rows in the meantime.
  const lookupOptions = await hydrateLookupFieldOptions(columns, result.items);

  // SortFeedback client toast (mounted as a sibling). The RSC cannot call
  // useToast itself. Render is null when there is no rejection — layout stays put.
  const sortBanner = sortRejected ? <SortFeedback objectApiName={objectKey} /> : null;

  if (result.items.length === 0) {
    return (
      <>
        {sortBanner}
        <EmptyState
          objectKey={objectKey}
          slug={slug}
          fields={fields}
          ordered={ordered}
          defaultColumns={defaultColumns}
          viewId={viewId}
          baselineView={baselineView}
          objectLabels={objectLabels}
          lookupOptions={lookupOptions}
          canDelete={canDelete}
          lowStock={url.lowStock}
          filtered={url.lowStock || Boolean(url.activeSearch) || Object.keys(resolved.filters).length > 0}
          clearable={
            Boolean(url.activeSearch) || [...url.flatParams.keys()].some((k) => k.startsWith('filter'))
          }
        />
      </>
    );
  }

  const nameColumn = columns.find(isNameField) ?? columns[0];
  const shown = withComputed(objectKey, columns);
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
    const cursorEnv: RecordListCursorEnvelope = result;
    const viewParams = url.flatParams;
    prevHref = url.cursor
      ? buildCursorFirstPageHref(url.pageSize, viewParams)
      : null;
    nextHref = cursorEnv.nextCursor
      ? buildCursorHref(cursorEnv.nextCursor, url.pageSize, viewParams)
      : null;
  } else {
    const offsetEnv: RecordListOffsetEnvelope = result;
    totalPages = Math.max(1, Math.ceil(offsetEnv.total / offsetEnv.pageSize));
    totalCount = offsetEnv.total;
    const viewParams = url.flatParams;
    prevHref =
      legacyPage > 1
        ? buildLegacyHref(viewParams, legacyPage - 1, url.pageSize)
        : null;
    nextHref =
      legacyPage < totalPages
        ? buildLegacyHref(viewParams, legacyPage + 1, url.pageSize)
        : null;
  }

  return (
    <>
      {sortBanner}
      <ListChrome
        objectKey={objectKey}
        slug={slug}
        fields={fields}
        ordered={ordered}
        defaultColumns={defaultColumns}
        viewId={viewId}
        baselineView={baselineView}
        objectLabels={objectLabels}
        lookupOptions={lookupOptions}
        canDelete={canDelete}
        lowStock={url.lowStock}
      >
        <EntityListBulkTable
          objectKey={objectKey}
          columns={shown.map((column) => {
            if ('computed' in column) {
              const { id, label, align, width } = column.computed;
              return { key: id, label, align, width };
            }
            const { field } = column;
            return {
              key: field.id,
              label: columnLabel(objectKey, field.apiName) ?? displayFieldLabel(field),
              sort: { objectApiName: objectKey, fieldApiName: field.apiName },
              ...columnLayout(field, nameColumn?.id === field.id),
            };
          })}
          rows={result.items.map((record) => {
            const currency = columns.some((f) => fieldBaseName(f.apiName) === 'currency')
              ? ''
              : String(record.data?.currency ?? '');
            return {
              record,
              disabled: rowDisabled,
              disabledTitle: rowDisabled ? UNREADABLE_ROW_TITLE : undefined,
              actions: (
                <EntityListRowActions
                  objectKey={objectKey}
                  slug={slug}
                  fields={fields}
                  record={record}
                  lookupOptions={lookupOptions}
                />
              ),
              cells: shown.map((column) => {
                if ('computed' in column) return { content: column.computed.render(record) };
                const { field } = column;
                const content = renderCellValue(record, field, lookupOptions, currency);
                if (nameColumn?.id !== field.id) return { content, empty: content === '—' };
                const primaryValue = String(record?.data?.[field.apiName] ?? '');
                return {
                  content: withThumbnail(record, primaryValue, (
                    <Link
                      href={`/sellium/${slug}/${record.id}`}
                      className={
                        looksLikeOrderReference(primaryValue)
                          ? 'font-mono text-xs text-primary hover:underline block truncate'
                          : 'font-semibold text-primary hover:underline block truncate'
                      }
                    >
                      {content}
                    </Link>
                  )),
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
    </ListChrome>
    </>
  );
}
