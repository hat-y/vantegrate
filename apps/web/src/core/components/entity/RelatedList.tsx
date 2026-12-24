'use client';

/**
 * One list of the records that point at this one: the columns of the child's own list, with its
 * search, filters, order and pages, all answered by the server. Each list keeps its own state.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import DataTable, {
  PAGER_BUTTON,
  type DataTableColumn,
  type DataTableSort,
} from '@/core/components/ui/DataTable';
import SearchInput from '@/core/components/ui/SearchInput';
import { PRODUCT_QUANTITY_COLUMN, columnLabel, computedColumns } from '@/core/lib/registry/computedColumns';
import {
  RELATED_LIST_PAGE_SIZE,
  type RelatedListColumn,
  type RelatedListPayload,
  type RelatedListQuery,
  type RelatedPageResult,
} from '@/core/lib/registry/relatedLists.types';
import { RECORD_PAGE_SLUGS } from '@/core/lib/registry/recordPages';
import { LOOKUP_NAMELESS } from '@/core/lib/registry/lookupNames';
import { fieldBaseName } from '@/core/lib/registry/defaultListColumns';
import { relatedNameCell } from '@/core/lib/registry/relatedListValues';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import {
  clauseToCriterion,
  clauseToListFilterEntry,
  criterionValueLabel,
  isFilterableField,
  operatorChipLabel,
} from '@/core/lib/filterOperators';
import type { FilterClauseDTO } from '@/core/types/viewPreferences';
import { userMessage } from '@/core/lib/errors/userError';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import RecordSection, { SECTION_BUTTON, SectionMessage, SortSelect } from './RecordSection';
import ListRowCard from './ListRowCard';
import { columnLayout, isNameField, renderCellValue, withComputed } from './listColumns';
import { FilterPanelButton } from './FilterPanelTrigger';
import RelatedListCreateButton from './RelatedListCreateButton';
import { relatedPageAction } from './RelatedList.actions';
import { rethrowNavigation } from './actionErrors';

export interface RelatedListProps {
  payload: RelatedListPayload;
  parentRecordId: string;
  /** Display label of the parent record for lookup prefills. */
  parentLabel?: string;
  /** Optional overflow actions per row (edit / delete). */
  renderRowActions?: (record: RecordEnvelope) => ReactNode;
}

const LINK_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:rounded-sm';

const CARD_FIELDS = 5;

interface View {
  q: string;
  filters: FilterClauseDTO[];
  sort: DataTableSort | null;
  page: number;
  /** The cursor of each page of a search, by page number minus one. */
  cursors: Array<string | undefined>;
}

const FIRST: View = { q: '', filters: [], sort: null, page: 1, cursors: [] };

/** The list as the record page brought it. */
const isFirst = (view: View) => !view.q && view.filters.length === 0 && !view.sort && view.page === 1;

function queryOf(view: View): RelatedListQuery {
  const query: RelatedListQuery = { page: view.page };
  if (view.q) query.q = view.q;
  if (view.q && view.page > 1) query.cursor = view.cursors[view.page - 1];
  if (view.sort) query.sort = view.sort.direction === 'desc' ? `-${view.sort.key}` : view.sort.key;
  if (view.filters.length > 0) {
    query.filter = Object.fromEntries(
      view.filters.flatMap((clause) => {
        const entry = clauseToListFilterEntry(clause);
        return entry ? [[entry.key, entry.value]] : [];
      }),
    );
  }
  return query;
}

/** A column the schema does not describe still has a header and a cell. */
function fieldOf(column: RelatedListColumn, fields: FieldDefinition[]): FieldDefinition {
  return (
    fields.find((f) => f.apiName === column.apiName) ??
    ({
      id: column.apiName,
      apiName: column.apiName,
      label: column.label,
      kind: column.kind,
      config: column.options ? { options: column.options } : {},
    } as FieldDefinition)
  );
}

type Loaded = Extract<RelatedPageResult, { kind: 'ok' }>;

export default function RelatedList({ payload, parentRecordId, parentLabel, renderRowActions }: RelatedListProps) {
  const { definition, fields } = payload;
  const router = useRouter();
  const [view, setView] = useState<View>(FIRST);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the answer to the last question counts.
  const asked = useRef(0);
  // The search box starts over when the search is taken away from outside it.
  const [searchKey, setSearchKey] = useState(0);

  const child = definition.childObjectApiName;
  const foreignKey = definition.foreignKeyFieldApiName;

  const read = async (next: View) => {
    const mine = ++asked.current;
    setBusy(true);
    let result: RelatedPageResult;
    try {
      result = await relatedPageAction({ childApiName: child, foreignKey, parentId: parentRecordId, query: queryOf(next) });
    } catch (err) {
      rethrowNavigation(err);
      result = { kind: 'error', error: userMessage(err, 'No se pudieron cargar estos registros.') };
    }
    if (mine !== asked.current) return;
    setBusy(false);
    if (result.kind === 'error') {
      setError(result.error);
      return;
    }
    // The last row of a page went away: the one before is now the last.
    if (result.items.length === 0 && next.page > 1) {
      const back = { ...next, page: next.page - 1 };
      setView(back);
      void read(back);
      return;
    }
    setError(null);
    setLoaded(result);
    if (result.nextCursor) {
      const cursor = result.nextCursor;
      setView((current) => {
        const cursors = [...current.cursors];
        cursors[next.page] = cursor;
        return { ...current, cursors };
      });
    }
  };

  const show = (next: View) => {
    setView(next);
    setError(null);
    if (isFirst(next)) {
      asked.current += 1;
      setBusy(false);
      setLoaded(null);
      return;
    }
    void read(next);
  };

  // The record page was loaded again (a row edited or deleted): the same question, asked again.
  const source = useRef(payload);
  useEffect(() => {
    if (source.current === payload) return;
    source.current = payload;
    if (!isFirst(view)) void read(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new payload asks again
  }, [payload]);

  const current = isFirst(view) ? null : loaded;
  const items = current?.items ?? payload.items;
  const total = current ? current.total : payload.total;
  const lookupOptions = { ...payload.lookupOptions, ...current?.lookupOptions };
  const filtered = Boolean(view.q) || view.filters.length > 0;
  const failed = payload.loadError;

  const byLines = definition.kind === 'by-lines';
  const readOnly = definition.readOnly === true || byLines;
  const showActions = !readOnly && typeof renderRowActions === 'function';

  const columnFields = payload.columns.map((column) => fieldOf(column, fields));
  const computed = [...(byLines ? [PRODUCT_QUANTITY_COLUMN] : []), ...computedColumns(child)];
  const shown = withComputed(child, columnFields, computed);
  const nameColumn = columnFields.find(isNameField) ?? columnFields[0];
  const hasRecordPage = Object.values(RECORD_PAGE_SLUGS).includes(definition.slug);
  const currencyColumn = columnFields.some((f) => fieldBaseName(f.apiName) === 'currency');

  const nameCell = (record: RecordEnvelope, field: FieldDefinition) => {
    const found = relatedNameCell(record, field.apiName);
    const name = found === record.id ? LOOKUP_NAMELESS : found;
    // A custom object has no record page: its row is named, not linked.
    if (!hasRecordPage) return <span className="block truncate">{name}</span>;
    return (
      <Link
        href={`/sellium/${definition.slug}/${record.id}`}
        title={name}
        className={`block truncate font-semibold text-primary hover:underline ${LINK_FOCUS}`}
      >
        {name}
      </Link>
    );
  };

  const cells = shown.map((column) => {
    if ('computed' in column) {
      const { id, sort, label, align, width, render } = column.computed;
      return { key: sort ?? id, header: label, align, width, sortable: Boolean(sort), cell: render };
    }
    const { field } = column;
    const isName = field.apiName === nameColumn?.apiName;
    const layout = columnLayout(field, isName);
    return {
      key: field.apiName,
      header: columnLabel(child, field.apiName) ?? displayFieldLabel(field),
      align: layout.align,
      // Room for the sort icon beside a header as long as «Stock mínimo».
      width: layout.width !== 120 ? layout.width : (field.label?.length ?? 0) > 10 ? 160 : 128,
      // Narrower than in the main list: a related list is read inside a record.
      minWidth: isName ? 140 : layout.minWidth,
      sortable: true,
      role: layout.role,
      cell: (record: RecordEnvelope) =>
        isName
          ? nameCell(record, field)
          : renderCellValue(
              record,
              field,
              lookupOptions,
              currencyColumn ? '' : String(record.data?.currency ?? ''),
            ),
    };
  });

  const tableColumns: DataTableColumn<RecordEnvelope>[] = [
    ...cells,
    ...(showActions
      ? [
          {
            key: '__actions',
            header: 'Acciones',
            headerNode: <span className="sr-only">Acciones</span>,
            width: 64,
            align: 'right' as const,
            cell: (record: RecordEnvelope) => renderRowActions(record),
          },
        ]
      : []),
  ];

  const filterFields = fields
    .filter((f) => f.apiName !== foreignKey && isFilterableField(f))
    .sort((a, b) => a.displayOrder - b.displayOrder);
  const chips = view.filters.map((clause, index) => {
    const field = fields.find((f) => f.apiName === clause.field);
    const criterion = clauseToCriterion(clause, index);
    const kind = field?.kind ?? 'text';
    const label = field ? displayFieldLabel(field) : clause.field;
    const value = criterionValueLabel(kind, criterion.operator, criterion.value);
    const named = lookupOptions[clause.field]?.find((o) => o.value === value)?.label ?? value;
    const operator = operatorChipLabel(kind, criterion.operator);
    return named ? `${label} ${operator} ${named}` : `${label} ${operator}`;
  });

  const pageCount = total == null ? null : Math.max(1, Math.ceil(total / RELATED_LIST_PAGE_SIZE));
  const first = (view.page - 1) * RELATED_LIST_PAGE_SIZE;
  const hasNext = view.q ? Boolean(view.cursors[view.page]) : pageCount !== null && view.page < pageCount;
  const paged = !failed && items.length > 0 && (view.page > 1 || (total ?? items.length) > items.length);
  // Nothing to look through: an empty list has no search of its own.
  const searchable = !failed && (filtered || (payload.total ?? payload.items.length) > 0);
  const sortable = cells.filter((c) => c.sortable);

  const clear = () => {
    setSearchKey((n) => n + 1);
    show({ ...FIRST, sort: view.sort });
  };

  const viewAll = byLines
    ? `/sellium/${definition.slug}?productId=${parentRecordId}`
    : `/sellium/${definition.slug}?${new URLSearchParams([[`filter[${foreignKey}]`, parentRecordId]])}`;

  const toolbar = searchable ? (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 @min-[640px]:flex-row @min-[640px]:items-center @min-[640px]:gap-3">
        <div className="min-w-0 flex-1">
          <SearchInput
            key={searchKey}
            scope="section"
            value={view.q}
            onChange={() => {}}
            onDebouncedChange={(q) => {
              if (q.trim() !== view.q) show({ ...view, q: q.trim(), page: 1, cursors: [] });
            }}
            ariaLabel={`Buscar en ${definition.label}`}
            placeholder="Buscar en registros…"
          />
        </div>
        <FilterPanelButton
          fields={filterFields}
          lookupOptions={lookupOptions}
          objectKey={child}
          filters={view.filters}
          onApply={(filters) => show({ ...view, filters, page: 1, cursors: [] })}
          allowFilterLogic={false}
        />
      </div>
      <SortSelect columns={sortable} sort={view.sort} onChange={(sort) => show({ ...view, sort, page: 1, cursors: [] })} />
      {chips.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2">
          {chips.map((chip, index) => (
            <button
              key={chip}
              type="button"
              aria-label={`Quitar ${chip}`}
              onClick={() =>
                show({ ...view, filters: view.filters.filter((_, i) => i !== index), page: 1, cursors: [] })
              }
              className={`inline-flex min-h-11 max-w-full items-center gap-1 rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium text-text-main hover:border-primary/40 sm:min-h-7 ${LINK_FOCUS}`}
            >
              <span className="truncate">{chip}</span>
              <X className="size-3 shrink-0 text-text-muted" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  ) : undefined;

  return (
    <RecordSection
      title={definition.label}
      count={failed ? '—' : (total ?? items.length)}
      listKey={definition.key}
      testId="related-list"
      busy={busy}
      toolbar={toolbar}
      actions={
        <>
          {byLines ? null : (
            <RelatedListCreateButton
              childObjectApiName={child}
              childSlug={definition.slug}
              childLabel={definition.label}
              childSingularLabel={definition.singularLabel}
              fields={fields}
              foreignKeyFieldApiName={foreignKey}
              parentRecordId={parentRecordId}
              parentLabel={parentLabel}
              lookupOptions={payload.lookupOptions}
              compact
            />
          )}
          <Link
            href={viewAll}
            className={`inline-flex min-h-11 items-center px-2 text-sm font-semibold text-primary hover:underline sm:min-h-9 ${LINK_FOCUS}`}
            data-testid="related-list-view-all"
            aria-label={`Ver todos los ${definition.label}`}
          >
            Ver todos
          </Link>
        </>
      }
    >
      {failed ? (
        <SectionMessage
          alert
          testId="related-list-error"
          title={failed}
          action={
            <button type="button" className={SECTION_BUTTON} data-testid="related-list-retry" onClick={() => router.refresh()}>
              Reintentar
            </button>
          }
        />
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-border-subtle px-4 py-3 text-sm text-status-danger">
          {error}
          <button type="button" className={SECTION_BUTTON} onClick={() => void read(view)}>
            Reintentar
          </button>
        </div>
      ) : null}
      {failed ? null : items.length === 0 ? (
        filtered ? (
          <SectionMessage
            title="No encontramos resultados"
            detail="Probá con otra búsqueda o cambiá los filtros."
            action={
              <button type="button" className={SECTION_BUTTON} onClick={clear}>
                Quitar búsqueda y filtros
              </button>
            }
          />
        ) : (
          <SectionMessage
            testId="related-list-empty"
            title={
              byLines
                ? 'Este producto todavía no está en ningún pedido.'
                : `Todavía no hay ${definition.label.toLocaleLowerCase('es')} vinculados a este registro.`
            }
          />
        )
      ) : (
        <DataTable
          rows={items}
          columns={tableColumns}
          rowKey={(record) => record.id}
          ariaLabel={definition.label}
          sort={view.sort}
          onSortChange={(sort) => show({ ...view, sort, page: 1, cursors: [] })}
          renderMobileCard={(record) => (
            <ListRowCard
              name={cells.find((c) => c.key === nameColumn?.apiName)?.cell(record)}
              status={((status) => (status ? { content: status.cell(record) } : undefined))(
                cells.find((c) => 'role' in c && c.role === 'status'),
              )}
              actions={showActions ? renderRowActions(record) : null}
              fields={cells
                .filter((c) => c.key !== nameColumn?.apiName && !('role' in c && c.role === 'status'))
                .map((c) => ({ key: c.key, label: c.header, content: c.cell(record) }))
                .filter((f) => f.content !== '—')
                .slice(0, CARD_FIELDS)}
            />
          )}
        />
      )}
      {paged ? (
        <nav
          aria-label={`Páginas de ${definition.label}`}
          className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-alt/40 px-4 py-2.5 text-xs text-text-muted"
        >
          <span className="tabular-nums">
            {total == null
              ? `Página ${view.page}`
              : `Mostrando ${first + 1}–${Math.min(total, first + RELATED_LIST_PAGE_SIZE)} de ${total}`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={`${PAGER_BUTTON} h-11 sm:h-9`}
              aria-disabled={view.page <= 1 || busy}
              disabled={view.page <= 1}
              onClick={() => (busy ? undefined : show({ ...view, page: view.page - 1 }))}
            >
              Anterior
            </button>
            <button
              type="button"
              className={`${PAGER_BUTTON} h-11 sm:h-9`}
              aria-disabled={!hasNext || busy}
              disabled={!hasNext && !busy}
              onClick={() => (busy || !hasNext ? undefined : show({ ...view, page: view.page + 1 }))}
            >
              Siguiente
            </button>
          </div>
        </nav>
      ) : null}
    </RecordSection>
  );
}
