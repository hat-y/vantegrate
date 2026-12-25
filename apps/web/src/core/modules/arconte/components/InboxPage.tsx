'use client';

/**
 * Mesa de entrada (Arconte): full-width drop zone + upload panel, shared FilterPanel (period,
 * origin, document type, supplier, amount, date), status filters, search, server-backed sort
 * and pagination (`10 / 20 / 50 / 100`, default `20`), and unified responsive `DataTable`.
 *
 * Period, filters, search, status, sort, page, and pageSize live in the URL so reload keeps
 * the exact view. The list polls while a reading is still expected to finish, and `keepPreviousData`
 * avoids flashing empty states while fetching the next page or sort order.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Columns3, Download, Search, Upload, X } from 'lucide-react';
import {
  DataTablePagination,
  TABLE_PAGE_SIZE_OPTIONS,
  type DataTableSort,
  type SortDirection,
} from '@/core/components/ui/DataTable';
import PageHeader from '@/core/components/ui/PageHeader';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { arconteDocuments, exportDocuments } from '../lib/client';
import { useArconteFieldAccess } from '../lib/fieldAccess';
import type { ArconteServerFilters } from '../lib/arconteFilterCatalog';
import {
  ALL_DATES,
  DEFAULT_DAYS,
  DEFAULT_THRESHOLD,
  DOCUMENT_TYPE_LABEL,
  EXPORT_FORMATS,
  INBOX_PERIODS,
  REREAD_HINT,
  REREAD_OFF,
  SOURCE_LABEL,
  STATUS_LABEL,
  isReading,
  type ArconteDocument,
  type DocumentSource,
  type DocumentStatus,
} from '../lib/contract';
import { useUploads, type UploadNotice } from '../lib/useUploads';
import { dateParam, inboxDays, oneOf, useUrlPatch } from '../lib/urlState';
import ArconteFilterPanelTrigger from './ArconteFilterPanelTrigger';
import DocumentsTable, { COLUMN_LABEL, isExportable, type ColumnKey, type RowReread } from './DocumentsTable';
import UploadPanel from './UploadPanel';
import PermissionsUnavailable from './PermissionsUnavailable';
import { useKeyboard } from '@/core/lib/shortcuts';
import { Btn, Card, FOCUS, useDismiss, useFocusTrap } from './ui';

const POLL_MS = 4000;
const FRESH_MS = 9000;
const DEFAULT_PAGE_SIZE = 20;
const SOURCES: DocumentSource[] = ['upload', 'whatsapp', 'email'];
const VALID_SORT_KEYS = new Set([
  'code',
  'supplierName',
  'issueDate',
  'totalAmount',
  'confidence',
  'status',
  'alertCount',
]);

const SORT_LABELS: Record<string, string> = {
  code: 'Documento',
  supplierName: 'Proveedor',
  issueDate: 'Fecha',
  totalAmount: 'Total',
  confidence: 'Confianza',
  status: 'Estado',
  alertCount: 'Alertas',
};

type StatusFilter = 'all' | DocumentStatus | 'alerts';

const FILTERS: { key: StatusFilter; label: string; dot: string }[] = [
  { key: 'all', label: 'Todos', dot: '' },
  { key: 'review', label: STATUS_LABEL.review, dot: 'bg-status-warning' },
  { key: 'processing', label: STATUS_LABEL.processing, dot: 'bg-status-info' },
  { key: 'validated', label: STATUS_LABEL.validated, dot: 'bg-primary' },
  { key: 'approved', label: STATUS_LABEL.approved, dot: 'bg-status-success' },
  { key: 'exported', label: STATUS_LABEL.exported, dot: 'bg-text-muted' },
  { key: 'error', label: STATUS_LABEL.error, dot: 'bg-status-danger' },
  { key: 'voided', label: STATUS_LABEL.voided, dot: 'bg-border-strong' },
  { key: 'alerts', label: 'Con alertas', dot: 'bg-status-warning' },
];

const FILTER_NAME: Record<StatusFilter, string> = {
  all: 'todos los estados',
  review: STATUS_LABEL.review,
  processing: STATUS_LABEL.processing,
  validated: STATUS_LABEL.validated,
  approved: STATUS_LABEL.approved,
  exported: STATUS_LABEL.exported,
  error: STATUS_LABEL.error,
  voided: STATUS_LABEL.voided,
  alerts: 'Con alertas',
};

function readStatus(raw: string | null): StatusFilter {
  return FILTERS.some((f) => f.key === raw) ? (raw as StatusFilter) : 'all';
}

function readSort(raw: string | null): DataTableSort | null {
  if (!raw) return null;
  const [key, dir] = raw.split(':');
  if (!key || !VALID_SORT_KEYS.has(key)) return null;
  const direction: SortDirection = dir === 'desc' ? 'desc' : 'asc';
  return { key, direction };
}

function readPositiveInt(raw: string | null, fallback: number, max = 10_000): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

function readNumericParam(raw: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? trimmed : '';
}

function triggerDownload(blob: Blob, fileName: string) {
  if (typeof URL.createObjectURL !== 'function') return;
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

export default function InboxPage() {
  const keyboard = useKeyboard();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { sp, replace } = useUrlPatch();
  const settings = useQuery({
    queryKey: ['arconte', 'settings'],
    queryFn: ({ signal }) => arconteDocuments.settings(signal),
  });

  const periodChoice = inboxDays(sp.get('days'));
  const days = periodChoice ?? settings.data?.defaultDays ?? (settings.isError ? DEFAULT_DAYS : null);
  const threshold = settings.data?.confidenceThreshold ?? DEFAULT_THRESHOLD;

  const origin = oneOf(sp.get('source'), SOURCES);
  const documentType = sp.get('documentType');
  const validDocType = documentType && documentType in DOCUMENT_TYPE_LABEL ? documentType : null;
  const supplier = (sp.get('supplier') ?? '').trim();
  const minTotal = readNumericParam(sp.get('minTotal'));
  const maxTotal = readNumericParam(sp.get('maxTotal'));
  const dateFrom = dateParam(sp.get('dateFrom'));
  const dateTo = dateParam(sp.get('dateTo'));
  const filter = readStatus(sp.get('status'));
  const sort = readSort(sp.get('sort'));
  const page = readPositiveInt(sp.get('page'), 1);
  const pageSize = readPositiveInt(sp.get('pageSize'), DEFAULT_PAGE_SIZE, 100);
  const [search, setSearch] = useState(() => sp.get('q') ?? '');
  const query = useDeferredValue(search.trim());

  const serverFilters = useMemo<ArconteServerFilters>(
    () => ({
      days: periodChoice,
      source: origin,
      documentType: validDocType,
      supplier,
      minTotal,
      maxTotal,
      dateFrom,
      dateTo,
    }),
    [periodChoice, origin, validDocType, supplier, minTotal, maxTotal, dateFrom, dateTo],
  );

  function applyServerFilters(next: ArconteServerFilters) {
    replace((p) => {
      if (next.days !== null) p.set('days', String(next.days));
      else p.delete('days');
      if (next.source) p.set('source', next.source);
      else p.delete('source');
      if (next.documentType) p.set('documentType', next.documentType);
      else p.delete('documentType');
      if (next.supplier) p.set('supplier', next.supplier);
      else p.delete('supplier');
      if (next.minTotal) p.set('minTotal', next.minTotal);
      else p.delete('minTotal');
      if (next.maxTotal) p.set('maxTotal', next.maxTotal);
      else p.delete('maxTotal');
      if (next.dateFrom) p.set('dateFrom', next.dateFrom);
      else p.delete('dateFrom');
      if (next.dateTo) p.set('dateTo', next.dateTo);
      else p.delete('dateTo');
      p.delete('page');
    });
  }

  function clearSingleParam(key: string) {
    replace((p) => {
      p.delete(key);
      p.delete('page');
    });
  }

  function setFilter(next: StatusFilter) {
    replace((p) => {
      if (next === 'all') p.delete('status');
      else p.set('status', next);
      p.delete('page');
    });
  }

  function setPeriodChoice(next: number) {
    replace((p) => {
      p.set('days', String(next));
      p.delete('page');
    });
  }

  function setSortChoice(next: DataTableSort | null) {
    replace((p) => {
      if (next) p.set('sort', `${next.key}:${next.direction}`);
      else p.delete('sort');
      p.delete('page');
    });
  }

  function setPageChoice(next: number) {
    replace((p) => {
      if (next <= 1) p.delete('page');
      else p.set('page', String(next));
    });
  }

  function setPageSizeChoice(next: number) {
    replace((p) => {
      if (next === DEFAULT_PAGE_SIZE) p.delete('pageSize');
      else p.set('pageSize', String(next));
      p.delete('page');
    });
  }

  function clearAllExtraFilters() {
    setSearch('');
    replace((p) => {
      p.delete('source');
      p.delete('documentType');
      p.delete('supplier');
      p.delete('minTotal');
      p.delete('maxTotal');
      p.delete('dateFrom');
      p.delete('dateTo');
      p.delete('q');
      p.delete('page');
    });
  }

  useEffect(() => {
    const current = sp.get('q') ?? '';
    if (current === query) return;
    replace((p) => {
      if (query) p.set('q', query);
      else p.delete('q');
      p.delete('page');
    });
  }, [query, replace, sp]);

  const [hiddenCols, setHiddenCols] = useState<ReadonlySet<ColumnKey>>(new Set());
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [panelOpen, setPanelOpen] = useState(true);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const notify = useCallback(
    (n: UploadNotice) => toast({ title: n.title, description: n.description, type: n.type }),
    [toast],
  );
  const uploads = useUploads({
    notify,
    onRead: useCallback(
      () => void queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] }),
      [queryClient],
    ),
    onAccepted: (id) => {
      setFresh((prev) => new Set(prev).add(id));
      setTimeout(
        () =>
          setFresh((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          }),
        FRESH_MS,
      );
      void queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] });
    },
  });
  const sortParam = sort ? `${sort.key}:${sort.direction}` : undefined;
  const statusParam = filter !== 'all' && filter !== 'alerts' ? filter : undefined;
  const alertsOnlyParam = filter === 'alerts' ? true : undefined;

  const list = useQuery({
    queryKey: [
      'arconte',
      'documents',
      {
        days,
        status: statusParam,
        alertsOnly: alertsOnlyParam,
        source: origin,
        documentType: validDocType,
        supplier,
        minTotal,
        maxTotal,
        dateFrom,
        dateTo,
        q: query,
        sort: sortParam,
        page,
        pageSize,
      },
    ],
    enabled: days !== null,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      arconteDocuments.list(
        {
          days: days as number,
          status: statusParam,
          alertsOnly: alertsOnlyParam,
          source: origin ?? undefined,
          documentType: validDocType ?? undefined,
          supplier: supplier || undefined,
          minTotal: minTotal || undefined,
          maxTotal: maxTotal || undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          q: query || undefined,
          sort: sortParam,
          page,
          pageSize,
        },
        signal,
      ),
    refetchInterval: (q) =>
      q.state.data?.documents.some(isReading) ? POLL_MS : false,
  });

  const docs = useMemo(() => list.data?.documents ?? [], [list.data]);
  // Defensive client narrowing while `keepPreviousData` holds the previous filter's page.
  const visible = useMemo(() => {
    if (filter === 'all') return docs;
    if (filter === 'alerts') return docs.filter((d) => d.alertCount > 0);
    return docs.filter((d) => d.status === filter);
  }, [docs, filter]);

  const allStatusTotal = useMemo(() => {
    const byStatus = list.data?.counts.byStatus;
    if (!byStatus) return list.data?.total ?? 0;
    return Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  }, [list.data]);

  /** A number that did not load is unknown, not zero. */
  const unknown = list.isError && !list.data;
  const countOf = (key: StatusFilter): number | string => {
    if (unknown) return '—';
    if (key === 'all') return allStatusTotal;
    if (key === 'alerts') {
      return list.data?.counts.alerts ?? docs.filter((d) => d.alertCount > 0).length;
    }
    return list.data?.counts.byStatus[key] ?? 0;
  };

  const selected = useMemo(() => {
    const live = new Set(docs.filter(isExportable).map((d) => d.id));
    return new Set([...selectedIds].filter((id) => live.has(id)));
  }, [docs, selectedIds]);

  const readyToExport = list.data?.summary.readyToExport ?? 0;
  const exportCount = selected.size || readyToExport;
  // The file carries every field of the document: all of them must be readable.
  const { access, unavailable } = useArconteFieldAccess();

  // ── Releer a stuck reading ──────────────────────────────────────────
  const rereadOff = settings.data?.features.Reread === false;
  const reprocess = useMutation({
    mutationFn: (doc: ArconteDocument) => arconteDocuments.reprocess(doc.id),
    onSuccess: () =>
      toast({
        title: 'Arconte está leyendo el documento otra vez',
        description: 'Los datos extraídos se actualizan en unos segundos.',
        type: 'info',
      }),
    onError: (err) =>
      toast({
        title: 'No se pudo completar la acción',
        description: userMessage(err, 'No se pudo releer el documento. Intentá de nuevo.'),
        type: 'error',
      }),
    onSettled: (_out, _err, doc) => {
      void queryClient.invalidateQueries({ queryKey: ['arconte', 'document', doc.id] });
      return queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] });
    },
  });
  const { mutate: runReread, isPending: rereadRunning } = reprocess;
  const reread = useMemo<RowReread>(
    () => ({
      offered: access.offersReread,
      disabled: rereadRunning || rereadOff || !access.canReread,
      title: rereadOff ? REREAD_OFF : access.canReread ? undefined : REREAD_HINT,
      run: runReread,
    }),
    [access.canReread, access.offersReread, rereadOff, rereadRunning, runReread],
  );

  // ── Export ──────────────────────────────────────────────────────────
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menuRef = useDismiss(menuOpen, closeMenu);
  const menuTrap = useFocusTrap<HTMLUListElement>(menuOpen);
  const [exporting, setExporting] = useState(false);

  async function runExport(format: (typeof EXPORT_FORMATS)[number]) {
    setMenuOpen(false);
    if (exporting) return;
    setExporting(true);
    const ids = [...selected];
    try {
      const file = await exportDocuments(format.api, ids);
      triggerDownload(file.blob, file.fileName);
      setSelectedIds(new Set());
      toast({
        title: 'Archivo generado',
        description: `Los ${file.count ?? (ids.length || readyToExport)} documentos del archivo (${format.ext}) ahora figuran como exportados.`,
        type: 'success',
      });
      await queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] });
    } catch (err) {
      toast({
        title: 'No se pudo exportar',
        description: userMessage(err, 'No se pudo generar el archivo. Intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setExporting(false);
    }
  }

  // ── Columnas popover ────────────────────────────────────────────────
  const [columnsOpen, setColumnsOpen] = useState(false);
  const closeColumns = useCallback(() => setColumnsOpen(false), []);
  const columnsRef = useDismiss(columnsOpen, closeColumns);
  const columnsTrap = useFocusTrap<HTMLDivElement>(columnsOpen);

  // On a phone the states are one row that scrolls inside the card.
  const statesRef = useRef<HTMLElement>(null);
  const [statesMore, setStatesMore] = useState({ left: false, right: false });
  const measureStates = useCallback(() => {
    const el = statesRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setStatesMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  const countsLoaded = Boolean(list.data);
  useEffect(() => {
    const el = statesRef.current;
    const chip = el?.querySelector('[aria-pressed="true"]');
    if (!el || !chip) return;
    const row = el.getBoundingClientRect();
    const box = chip.getBoundingClientRect();
    // Only the row moves: scrollIntoView would move the page too.
    if (box.left < row.left) el.scrollLeft -= row.left - box.left + 32;
    else if (box.right > row.right) el.scrollLeft += box.right - row.right + 32;
    measureStates();
  }, [filter, countsLoaded, measureStates]);
  useEffect(() => {
    const el = statesRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureStates);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureStates]);

  const base = list.data;
  const baseCount = base?.total ?? 0;
  const hasExtraFilters = Boolean(
    origin || validDocType || supplier || minTotal || maxTotal || dateFrom || dateTo || query,
  );
  const noFilters = filter === 'all' && !hasExtraFilters;
  const periodLabel = INBOX_PERIODS.find((p) => p.days === days)?.label ?? `Últimos ${days} días`;
  const summary = base?.summary;

  function pickFiles(files: FileList | File[] | null) {
    const arr = files ? Array.from(files) : [];
    if (!arr.length) return;
    setPanelOpen(true);
    uploads.addFiles(arr);
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Mesa de entrada"
        actions={
          access.canExport || access.canUpload ? (
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:flex-col max-sm:items-stretch">
            {access.canExport ? (
              <div ref={menuRef} className="relative">
                <Btn
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  disabled={unknown || exportCount === 0 || exporting || !access.readAll}
                  title={
                    unavailable
                      ? 'No se pudieron cargar tus permisos.'
                      : access.readAll
                      ? 'Exporta los documentos que tildaste, o todos los aprobados si no tildaste ninguno, y los marca como exportados'
                      : 'Exportar escribe todos los campos: necesitás permiso de lectura sobre todos.'
                  }
                  className="max-sm:w-full"
                  onClick={() => setMenuOpen((o) => !o)}
                >
                  <Download className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {selected.size
                      ? `Exportar seleccionados (${selected.size})`
                      : `Exportar aprobados (${unknown ? '—' : readyToExport})`}
                  </span>
                  <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
                </Btn>
                {menuOpen ? (
                  <ul
                    ref={menuTrap}
                    role="menu"
                    aria-label="Formato de exportación"
                    className="absolute right-0 top-12 sm:top-11 z-40 m-0 min-w-[300px] max-w-[calc(100vw-2rem)] list-none rounded-xl border border-border-subtle bg-surface p-1 shadow-modal"
                  >
                    <li
                      role="presentation"
                      className="mb-1 border-b border-border-subtle p-2 text-xs leading-4 text-text-muted"
                    >
                      {selected.size
                        ? `Se exportan los ${selected.size} documentos tildados.`
                        : `Se exportan los ${readyToExport} documentos aprobados.`}
                    </li>
                    {EXPORT_FORMATS.map((f, i) => (
                      <li role="none" key={f.key}>
                        <button
                          role="menuitem"
                          type="button"
                          autoFocus={i === 0}
                          className={`flex min-h-11 w-full items-center gap-2 rounded-md sm:min-h-9 px-2 py-1.5 text-left text-sm hover:bg-surface-alt ${FOCUS}`}
                          onClick={() => void runExport(f)}
                        >
                          {f.label}
                          <small className="ml-auto text-xs text-text-muted">{f.ext}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {access.canUpload ? (
              <Btn
                variant="primary"
                className="max-sm:order-first max-sm:w-full"
                onClick={() => fileInput.current?.click()}
              >
                + Subir documentos
              </Btn>
            ) : null}
          </div>
          ) : undefined
        }
      />

      {access.canUpload ? (
        <>
          {/* Full-width dropzone on desktop/laptop/tablet; hidden on narrow mobile where "+ Subir documentos" is primary */}
          <section
            aria-label="Ingreso de documentos"
            className="@max-[639px]/workspace:hidden"
          >
            <div
              data-testid="arconte-dropzone"
              data-over={dragging}
              onDragEnter={(ev) => {
                ev.preventDefault();
                setDragging(true);
              }}
              onDragOver={(ev) => {
                ev.preventDefault();
                setDragging(true);
              }}
              onDragLeave={(ev) => {
                ev.preventDefault();
                setDragging(false);
              }}
              onDrop={(ev) => {
                ev.preventDefault();
                setDragging(false);
                pickFiles(ev.dataTransfer?.files ?? null);
              }}
              className={[
                'flex min-w-0 items-center gap-3 rounded-xl border-2 border-dashed px-4 py-3 transition-colors',
                dragging
                  ? 'border-solid border-primary bg-primary-soft'
                  : 'border-border-strong bg-surface',
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className="grid size-9 flex-none place-items-center rounded-full bg-primary-soft text-primary"
              >
                <Upload className="size-[18px]" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-base font-bold leading-[22px] tracking-tight">
                  Soltá los documentos acá
                </h2>
                <p className="text-[13px] leading-[18px] text-text-muted">
                  PDF, JPG, PNG o WEBP · hasta 4 MB por archivo
                </p>
              </div>
            </div>
          </section>

          <input
            ref={fileInput}
            type="file"
            multiple
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            className="sr-only"
            tabIndex={-1}
            aria-label="Elegir documentos"
            onChange={(ev) => {
              pickFiles(ev.target.files);
              ev.target.value = '';
            }}
          />
        </>
      ) : null}

      {unavailable ? <PermissionsUnavailable /> : null}

      <Card aria-label="Documentos recibidos" className="!overflow-visible">
        <div className="relative z-30 flex flex-wrap items-center gap-2.5 rounded-t-xl border-b border-border-subtle bg-surface-workspace px-4 py-3 @max-[639px]/workspace:px-3">
          <div className="relative min-w-0 flex-1 basis-[220px] @max-[639px]/workspace:basis-full">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
              placeholder={keyboard === 'none' ? 'Buscar en registros…' : 'Buscar en registros… (atajo /)'}
              data-search="list"
              aria-label="Buscar en registros"
              autoComplete="off"
              onKeyDown={(ev) => {
                if (ev.key === 'Escape') setSearch('');
              }}
              className={`h-11 sm:h-9 w-full rounded-md border border-border-subtle bg-surface pl-9 pr-3 text-sm placeholder:text-text-muted ${FOCUS}`}
            />
          </div>

          <div className="flex items-center gap-2 @max-[639px]/workspace:grid @max-[639px]/workspace:w-full @max-[639px]/workspace:grid-cols-[auto_1fr]">
            <ArconteFilterPanelTrigger
              filters={serverFilters}
              sourceCounts={base?.counts.bySource}
              onApply={applyServerFilters}
            />

            {/* Mobile sort selector (aligned cleanly beside Filtros on narrow containers) */}
            <div className="hidden min-w-0 @max-[639px]/workspace:block">
              <select
                aria-label="Ordenar documentos"
                value={sortParam ?? ''}
                onChange={(ev) => setSortChoice(readSort(ev.target.value || null))}
                className={`h-11 sm:h-9 w-full rounded-md border border-border-subtle bg-surface px-2.5 text-xs font-semibold text-text-main ${FOCUS}`}
              >
                <option value="">Ordenar: Recientes</option>
                <option value="supplierName:asc">Proveedor (A–Z)</option>
                <option value="issueDate:desc">Fecha (más nueva)</option>
                <option value="totalAmount:desc">Total (mayor primero)</option>
                <option value="totalAmount:asc">Total (menor primero)</option>
                <option value="confidence:asc">Confianza (menor primero)</option>
              </select>
            </div>

            <div ref={columnsRef} className="relative @max-[639px]/workspace:hidden">
              <Btn
                aria-expanded={columnsOpen}
                aria-controls="arconte-popover-columns"
                className="!px-3 !text-xs"
                onClick={() => setColumnsOpen((o) => !o)}
              >
                <Columns3 className="size-4" aria-hidden="true" />
                Columnas
              </Btn>
              {columnsOpen ? (
                <div
                  ref={columnsTrap}
                  id="arconte-popover-columns"
                  className="absolute right-0 top-11 z-50 min-w-[240px] rounded-xl border border-border-subtle bg-surface p-3 shadow-modal"
                >
                  <h3 className="mb-2 font-display text-sm font-bold">Columnas</h3>
                  {(Object.keys(COLUMN_LABEL) as ColumnKey[]).map((c) => (
                    <label key={c} className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={!hiddenCols.has(c)}
                        onChange={(ev) =>
                          setHiddenCols((prev) => {
                            const next = new Set(prev);
                            if (ev.target.checked) next.delete(c);
                            else next.add(c);
                            return next;
                          })
                        }
                      />
                      {COLUMN_LABEL[c]}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div
          aria-label="Filtros activos"
          className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2 @max-[639px]/workspace:px-3"
        >
          <span className="inline-flex items-center rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium">
            Recibidos: {periodLabel}
          </span>
          {origin ? (
            <button
              type="button"
              aria-label={`Quitar filtro de origen ${SOURCE_LABEL[origin]}`}
              onClick={() => clearSingleParam('source')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Origen: {SOURCE_LABEL[origin]}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {validDocType ? (
            <button
              type="button"
              aria-label={`Quitar filtro de tipo ${DOCUMENT_TYPE_LABEL[validDocType]}`}
              onClick={() => clearSingleParam('documentType')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Tipo: {DOCUMENT_TYPE_LABEL[validDocType]}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {supplier ? (
            <button
              type="button"
              aria-label={`Quitar filtro de proveedor ${supplier}`}
              onClick={() => clearSingleParam('supplier')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Proveedor: {supplier}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {minTotal ? (
            <button
              type="button"
              aria-label="Quitar filtro de total mínimo"
              onClick={() => clearSingleParam('minTotal')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Total ≥ {minTotal}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {maxTotal ? (
            <button
              type="button"
              aria-label="Quitar filtro de total máximo"
              onClick={() => clearSingleParam('maxTotal')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Total ≤ {maxTotal}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {dateFrom ? (
            <button
              type="button"
              aria-label="Quitar filtro de fecha desde"
              onClick={() => clearSingleParam('dateFrom')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Fecha ≥ {dateFrom}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {dateTo ? (
            <button
              type="button"
              aria-label="Quitar filtro de fecha hasta"
              onClick={() => clearSingleParam('dateTo')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-primary/30 bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary hover:border-primary/50 ${FOCUS}`}
            >
              Fecha ≤ {dateTo}
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          {query ? (
            <button
              type="button"
              aria-label={`Quitar búsqueda «${query}»`}
              onClick={() => setSearch('')}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium hover:border-primary/40 ${FOCUS}`}
            >
              Búsqueda: {query}
              <X className="size-3 text-text-muted" aria-hidden="true" />
            </button>
          ) : null}
          {sort ? (
            <button
              type="button"
              aria-label="Quitar orden"
              onClick={() => setSortChoice(null)}
              className={`inline-flex min-h-11 items-center gap-1 rounded-md border sm:min-h-0 border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium hover:border-primary/40 ${FOCUS}`}
            >
              Orden: {SORT_LABELS[sort.key] ?? sort.key} ({sort.direction === 'asc' ? 'asc' : 'desc'})
              <X className="size-3 text-text-muted" aria-hidden="true" />
            </button>
          ) : null}
          {hasExtraFilters ? (
            <button
              type="button"
              onClick={clearAllExtraFilters}
              className="min-h-11 rounded px-1 text-xs font-semibold text-primary hover:underline sm:min-h-0"
            >
              Limpiar
            </button>
          ) : null}
        </div>

        <div className="relative min-w-0 border-b border-border-subtle">
          {statesMore.left ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-gradient-to-r from-deep-navy/10 to-transparent"
            />
          ) : null}
          {statesMore.right ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-6 bg-gradient-to-l from-deep-navy/12 to-transparent"
            />
          ) : null}
          <nav
            ref={statesRef}
            onScroll={measureStates}
            aria-label="Estados"
            className="flex items-center gap-2 overflow-x-auto overscroll-x-contain px-4 py-2.5 @max-[639px]/workspace:px-3 @min-[640px]/workspace:flex-wrap"
          >
            {FILTERS.map((f) => (
              <span key={f.key} className="contents">
                {f.key === 'alerts' ? (
                  <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border-subtle" />
                ) : null}
                <button
                  type="button"
                  aria-pressed={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className={[
                    'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors',
                    FOCUS,
                    filter === f.key
                      ? 'border-primary bg-primary text-white'
                      : 'border-border-subtle bg-surface hover:border-primary/40',
                  ].join(' ')}
                >
                  {f.dot ? (
                    <span
                      aria-hidden="true"
                      className={[
                        'size-2 rounded-full',
                        f.dot,
                        filter === f.key ? 'ring-2 ring-white' : '',
                      ].join(' ')}
                    />
                  ) : null}
                  <span>{f.label}</span>
                  <span
                    className={[
                      'tabular-nums',
                      filter === f.key ? 'text-white' : 'text-text-muted',
                    ].join(' ')}
                  >
                    {countOf(f.key)}
                  </span>
                </button>
              </span>
            ))}
          </nav>
        </div>

        {list.isError && list.data ? (
          <p role="alert" className="border-b border-border-subtle px-4 py-2 text-xs text-status-danger">
            No se pudo actualizar la lista: se muestran los últimos datos.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>
              Reintentar
            </button>
          </p>
        ) : null}

        {unknown ? (
          <div role="alert" className="px-4 py-16 text-center">
            <h3 className="text-lg text-text-muted">No se pudieron cargar los documentos.</h3>
            <p className="mb-4 mt-1 text-sm">
              {userMessage(list.error, 'Revisá tu conexión e intentá de nuevo.')}
            </p>
            <Btn onClick={() => void list.refetch()}>Reintentar</Btn>
          </div>
        ) : list.isPending ? (
          <p role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
            Cargando documentos…
          </p>
        ) : visible.length > 0 ? (
          <>
            <DocumentsTable
              docs={visible}
              exporting={access.canExport}
              hidden={hiddenCols}
              selected={selected}
              fresh={fresh}
              reread={reread}
              threshold={threshold}
              sort={sort}
              onSortChange={setSortChoice}
              onToggle={(id, on) =>
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  if (on) next.add(id);
                  else next.delete(id);
                  return next;
                })
              }
              onToggleAll={(on) =>
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  for (const d of visible.filter(isExportable)) {
                    if (on) next.add(d.id);
                    else next.delete(d.id);
                  }
                  return next;
                })
              }
            />
            <DataTablePagination
              page={base?.page ?? page}
              pageSize={base?.pageSize ?? pageSize}
              total={base?.total ?? visible.length}
              pageSizeOptions={TABLE_PAGE_SIZE_OPTIONS}
              onPageChange={setPageChoice}
              onPageSizeChange={setPageSizeChoice}
              itemLabel="documentos"
            />
          </>
        ) : (
          <div className="min-h-64 px-4 py-16 text-center" data-testid="arconte-empty">
            <h3 className="text-lg leading-7 text-text-muted">
              {baseCount === 0 && noFilters && days === ALL_DATES
                ? 'Todavía no hay documentos.'
                : docs.length === 0
                  ? 'No se recibieron documentos con estos filtros.'
                  : 'No hay documentos en este estado.'}
            </h3>
            <p className="mb-4 mt-1 text-sm">
              Filtros activos: {FILTER_NAME[filter]}
              {origin ? ` · origen ${SOURCE_LABEL[origin]}` : ''}
              {query ? ` · búsqueda «${query}»` : ''} · {periodLabel}.{' '}
              {access.canUpload
                ? 'Ampliá la búsqueda o subí un documento para ver Arconte en acción.'
                : 'Ampliá la búsqueda.'}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {filter !== 'all' || hasExtraFilters ? (
                <Btn
                  onClick={() => {
                    setFilter('all');
                    clearAllExtraFilters();
                  }}
                >
                  Ver todos los estados
                </Btn>
              ) : null}
              {days === ALL_DATES ? null : days === 365 ? (
                <Btn onClick={() => setPeriodChoice(ALL_DATES)}>Ver todo</Btn>
              ) : (
                <Btn onClick={() => setPeriodChoice(365)}>Ampliar al último año</Btn>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 rounded-b-xl border-t border-border-subtle px-4 py-3 text-xs leading-4 text-text-muted @max-[639px]/workspace:px-3">
          <span>
            <b className="font-semibold tabular-nums text-text-main">
              {unknown ? '—' : (base?.total ?? visible.length)}
            </b>{' '}
            {(base?.total ?? visible.length) === 1 ? 'documento' : 'documentos'}
          </span>
          {summary ? (
            <span>
              <b className="font-semibold tabular-nums text-text-main">{summary.toReview}</b> para
              revisar ·{' '}
              <b className="font-semibold tabular-nums text-text-main">
                {summary.readyToExport}
              </b>{' '}
              listos para exportar ·{' '}
              <b className="font-semibold tabular-nums text-text-main">
                {summary.straightThroughPct}%
              </b>{' '}
              pasan sin que nadie los toque
            </span>
          ) : null}
        </div>
      </Card>

      {panelOpen ? (
        <UploadPanel items={uploads.items} onClose={() => setPanelOpen(false)} />
      ) : null}
    </div>
  );
}
