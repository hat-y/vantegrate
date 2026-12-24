'use client';

/**
 * One list of the records that point at this one: the columns of the child's own list, with its
 * search, filters, order and pages, all answered by the server. Each list keeps its own state.
 */

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import DataTable, {
  PAGER_BUTTON,
  type DataTableColumn,
  type DataTableSort,
} from '@/core/components/ui/DataTable';
import SearchInput from '@/core/components/ui/SearchInput';
import {
  PRODUCT_QUANTITY_COLUMN,
  asListed,
  columnLabel,
  computedColumns,
  computedFilterFields,
} from '@/core/lib/registry/computedColumns';
import { LAST_ASKABLE_PAGE, filterParamKey, parseFilters, parsePage, parseSort } from '@/core/hooks/useListViewState';
import { conditionText, conditionsAtFault } from '@/core/lib/filterConditions';
import { usePageState } from '@/core/lib/pageState';
import { chipAt, useKeptFocus } from '@/core/hooks/useKeptFocus';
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
import { clauseToListFilterEntry, isFilterableField } from '@/core/lib/filterOperators';
import type { FilterClauseDTO } from '@/core/types/viewPreferences';
import { userMessage } from '@/core/lib/errors/userError';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import RecordSection, { SECTION_BUTTON, SectionMessage, SortSelect, TableLoading } from './RecordSection';
import ListRowCard from './ListRowCard';
import { columnLayout, isNameField, nameType, renderCellValue, withComputed } from './listColumns';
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

const FILTERS_BUTTON = '[data-testid="filter-panel-trigger"]';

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

const sortKeyOf = (sort: DataTableSort) => (sort.direction === 'desc' ? `-${sort.key}` : sort.key);

/** A view as the address of the record keeps it. */
function membersOf(view: View): URLSearchParams {
  const members = new URLSearchParams();
  if (view.q) members.set('q', view.q);
  for (const clause of view.filters) members.append(filterParamKey(clause.field, clause.operator), String(clause.value));
  if (view.sort) members.set('sort', sortKeyOf(view.sort));
  if (view.page > 1) members.set('page', String(view.page));
  if (view.q && view.page > 1) members.set('cursors', view.cursors.map((c) => c ?? '').join(','));
  return members;
}

function viewOf(members: URLSearchParams): View {
  const [sort] = parseSort(members.get('sort'));
  const q = members.get('q') ?? '';
  const cursors = (members.get('cursors') ?? '').split(',').map((c) => c || undefined);
  const page = Math.min(parsePage(members.get('page')), LAST_ASKABLE_PAGE);
  return { q, filters: parseFilters(members), sort: sort ? { key: sort.field, direction: sort.direction } : null, page, cursors };
}

/** A page of a search is reached by its cursor: one typed in the address has none. */
const lacksCursor = (view: View) => Boolean(view.q) && view.page > 1 && !view.cursors[view.page - 1];

/** How many pages of a search are walked, at most, to reach a typed one. */
const MAX_WALK = 100;

/** The list as the record page brought it. */
const isFirst = (view: View) => !view.q && view.filters.length === 0 && !view.sort && view.page === 1;

function queryOf(view: View): RelatedListQuery {
  const query: RelatedListQuery = { page: view.page };
  if (view.q) query.q = view.q;
  if (view.q && view.page > 1) query.cursor = view.cursors[view.page - 1];
  if (view.sort) query.sort = sortKeyOf(view.sort);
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

/** An empty list claims there are none only to who sees every record. */
function emptyWords({ kind, label }: RelatedListPayload['definition'], seesAll: boolean): string {
  if (kind === 'by-lines') {
    return seesAll ? 'Este producto todavía no está en ningún pedido.' : 'No hay pedidos con este producto que puedas ver.';
  }
  const things = label.toLocaleLowerCase('es');
  return seesAll
    ? `Todavía no hay ${things} vinculados a este registro.`
    : `No hay ${things} vinculados a este registro que puedas ver.`;
}

type Loaded = Extract<RelatedPageResult, { kind: 'ok' }>;

export default function RelatedList({ payload, parentRecordId, parentLabel, renderRowActions }: RelatedListProps) {
  const { definition, fields } = payload;
  const router = useRouter();
  // The list as the person has it is in the address of the record, so coming back finds it.
  const [kept, keep] = usePageState(`r.${definition.key.replace(/:/g, '.')}.`);
  const view = viewOf(new URLSearchParams(kept));
  const [toolbarRoot, keepFocus] = useKeptFocus<HTMLDivElement>();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [answered, setAnswered] = useState<{ of: string; result: RelatedPageResult } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The search box starts over when the search is taken away from outside it.
  const [searchKey, setSearchKey] = useState(0);
  // A record page loaded again (a row edited or deleted) asks the same question again.
  const [seen, setSeen] = useState({ payload, version: 0 });
  if (seen.payload !== payload) setSeen({ payload, version: seen.version + 1 });
  const asking = `${kept}#${seen.version}#${attempt}`;

  const child = definition.childObjectApiName;
  const foreignKey = definition.foreignKeyFieldApiName;

  useEffect(() => {
    const asked = viewOf(new URLSearchParams(kept));
    if (isFirst(asked)) return;
    // Only the answer to the last question counts.
    let live = true;
    const ask = (view: View) =>
      relatedPageAction({ childApiName: child, foreignKey, parentId: parentRecordId, query: queryOf(view) }).catch(
        (err: unknown): RelatedPageResult => {
          rethrowNavigation(err);
          return { kind: 'error', error: userMessage(err, 'No se pudieron cargar estos registros.') };
        },
      );
    // Page by page up to the typed one, or to the last there is.
    const walk = async () => {
      let view: View = { ...asked, page: 1, cursors: [] };
      let result = await ask(view);
      while (live && result.kind === 'ok' && result.nextCursor && view.page < Math.min(asked.page, MAX_WALK)) {
        const cursors = [...view.cursors];
        cursors[view.page] = result.nextCursor;
        view = { ...view, page: view.page + 1, cursors };
        result = await ask(view);
      }
      if (live && result.kind === 'ok') keep(membersOf(view));
      return result;
    };
    const walking = lacksCursor(asked);
    (walking ? walk() : ask(asked))
      .then((result) => {
        // A walk that ended well has written where it got to, and that is asked next.
        if (!live || (walking && result.kind === 'ok')) return;
        // Past the end (rows went away, or an old address): one jump to the last page there is.
        if (result.kind === 'ok' && result.items.length === 0 && asked.page > 1) {
          // A search knows only the page before; a counted list, how many pages it has.
          const last =
            asked.q || result.total == null
              ? asked.page - 1
              : Math.max(1, Math.min(asked.page - 1, Math.ceil(result.total / RELATED_LIST_PAGE_SIZE)));
          keep(membersOf({ ...asked, page: last }));
          return;
        }
        setAnswered({ of: asking, result });
        if (result.kind === 'ok') setLoaded(result);
      });
    return () => {
      live = false;
    };
  }, [asking, kept, keep, child, foreignKey, parentRecordId]);

  const settled = answered?.of === asking ? answered.result : null;
  const busy = !isFirst(view) && !settled;
  const failure = !isFirst(view) && settled?.kind === 'error' ? settled : null;

  // While an answer is on its way the rows on screen stay, marked busy. Coming back to a list as
  // it was left there are none to keep, and a refused question shows none: never the first rows
  // under a filter or order that was not applied.
  // The server renders without the address, so what is kept counts only once the person turns it.
  const [turned, setTurned] = useState(false);
  const current = isFirst(view) || failure ? null : loaded;
  const waiting = busy && !current && !turned;
  const show = (next: View) => {
    if (!waiting) setTurned(true);
    keep(membersOf(next));
  };
  const none = Boolean(failure) || waiting;
  const items = none ? [] : (current?.items ?? payload.items);
  const total = none ? null : current ? current.total : payload.total;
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
        className={`block truncate text-primary hover:underline ${nameType(name)} ${LINK_FOCUS}`}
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

  const filterFields = [
    ...fields
      .filter((f) => f.apiName !== foreignKey && isFilterableField(f))
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((f) => asListed(child, f)),
    ...computedFilterFields(child, fields, byLines),
  ];
  const chips = view.filters.map((clause) =>
    conditionText(filterFields.find((f) => f.apiName === clause.field), clause, lookupOptions[clause.field]),
  );
  const fault = failure?.refused === 'filter' ? conditionsAtFault(view.filters, filterFields) : null;

  const pageCount = total == null ? null : Math.max(1, Math.ceil(total / RELATED_LIST_PAGE_SIZE));
  const first = (view.page - 1) * RELATED_LIST_PAGE_SIZE;
  // A search pages by cursor: the answer on screen says whether there is more.
  const nextCursor = settled?.kind === 'ok' ? (settled.nextCursor ?? undefined) : undefined;
  const hasNext = view.q ? Boolean(nextCursor) : pageCount !== null && view.page < pageCount;
  const turnTo = (page: number) => {
    const cursors = [...view.cursors];
    if (page > view.page) cursors[view.page] = nextCursor;
    show({ ...view, page, cursors });
  };
  const paged = !failed && !none && items.length > 0 && (view.page > 1 || (total ?? items.length) > items.length);
  // Nothing to look through: an empty list has no search of its own.
  const searchable = !failed && (filtered || (payload.total ?? payload.items.length) > 0);
  const sortable = cells.filter((c) => c.sortable);

  const clear = () => {
    setSearchKey((n) => n + 1);
    show({ ...FIRST, sort: view.sort });
  };

  // What was pressed goes away with what it takes: the focus stays among the controls.
  const takeAway = (pressed: Element, index: number, filters: FilterClauseDTO[]) => {
    keepFocus(pressed, chipAt(index, FILTERS_BUTTON));
    show({ ...view, filters, page: 1, cursors: [] });
  };

  // «Ver todos» takes what is in use, each thing there to be read and taken away.
  const carried = new URLSearchParams([[byLines ? 'productId' : `filter[${foreignKey}]`, parentRecordId]]);
  if (view.q) carried.set('q', view.q);
  for (const clause of view.filters) carried.append(filterParamKey(clause.field, clause.operator), String(clause.value));
  // Without one of their choosing the list shows the newest first, over the order of any view.
  carried.set('sort', view.sort ? sortKeyOf(view.sort) : '-createdAt');
  carried.set('from', 'related');
  const list = payload.listHref === undefined ? `/sellium/${definition.slug}` : payload.listHref;
  const viewAll = list === null ? null : `${list}?${carried}`;

  const toolbar = searchable ? (
    <div ref={toolbarRoot} className="flex flex-col gap-2">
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
              key={`${view.filters[index].field}${view.filters[index].operator}`}
              type="button"
              data-chip
              aria-label={`Quitar ${chip}`}
              onClick={(event) =>
                takeAway(event.currentTarget, index, view.filters.filter((_, i) => i !== index))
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
      count={failed || none ? '—' : (total ?? items.length)}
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
          {viewAll ? (
            <Link
              href={viewAll}
              className={`inline-flex min-h-11 items-center px-2 text-sm font-semibold text-primary hover:underline sm:min-h-9 ${LINK_FOCUS}`}
              data-testid="related-list-view-all"
              aria-label={`Ver todos los ${definition.label}`}
            >
              Ver todos
            </Link>
          ) : null}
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
      {failure ? (
        <SectionMessage
          alert
          testId="related-list-refused"
          title={failure.error}
          detail={fault?.detail}
          action={
            failure.refused === 'access' ? undefined : (
              <button
                type="button"
                className={SECTION_BUTTON}
                onClick={(event) => {
                  keepFocus(event.currentTarget, (root) => root.querySelector(FILTERS_BUTTON));
                  if (fault) show({ ...view, filters: fault.kept, page: 1, cursors: [] });
                  else if (failure.refused === 'sort') show({ ...view, sort: null, page: 1, cursors: [] });
                  else setAttempt((n) => n + 1);
                }}
              >
                {fault?.action ?? (failure.refused === 'sort' ? 'Quitar el orden' : 'Reintentar')}
              </button>
            )
          }
        />
      ) : null}
      {waiting ? <TableLoading label="Cargando…" /> : null}
      {failed || none ? null : items.length === 0 ? (
        filtered ? (
          <SectionMessage
            title="No encontramos resultados"
            detail="Probá con otra búsqueda o cambiá los filtros."
            action={
              <button
                type="button"
                className={SECTION_BUTTON}
                onClick={(event) => {
                  keepFocus(event.currentTarget, (root) => root.querySelector('input'));
                  clear();
                }}
              >
                Quitar búsqueda y filtros
              </button>
            }
          />
        ) : (
          <SectionMessage
            testId="related-list-empty"
            title={emptyWords(definition, payload.seesAll === true)}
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
              onClick={() => (busy || view.page <= 1 ? undefined : turnTo(view.page - 1))}
            >
              Anterior
            </button>
            <button
              type="button"
              className={`${PAGER_BUTTON} h-11 sm:h-9`}
              aria-disabled={!hasNext || busy}
              onClick={() => (busy || !hasNext ? undefined : turnTo(view.page + 1))}
            >
              Siguiente
            </button>
          </div>
        </nav>
      ) : null}
    </RecordSection>
  );
}
