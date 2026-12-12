'use client';

/**
 * Mesa de entrada (Arconte): drop zone + upload panel, origin chips, status filters, period,
 * search, the documents table and the export menu. Mirrors design/arconte-os/01-mesa-de-entrada.
 *
 * One list request per (period, origin, search); the status and "Con alertas" filters narrow that
 * list in the browser, so every chip shows its count and a status change costs no request. Period,
 * origin, search and status live in the URL, so a reload keeps them. The list is polled while any
 * document is `processing`, and a new filter keeps the previous rows until the next answer arrives.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  Download,
  Columns3,
  Filter,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { useToast } from '@/core/components/ui/Toast';
import { arconteDocuments, exportDocuments } from '../lib/client';
import {
  DEFAULT_DAYS,
  DEFAULT_THRESHOLD,
  EXPORT_FORMATS,
  PERIODS,
  SOURCE_LABEL,
  SOURCE_LONG_LABEL,
  STATUS_LABEL,
  type DocumentSource,
  type DocumentStatus,
} from '../lib/contract';
import { useUploads, type UploadNotice } from '../lib/useUploads';
import { inboxDays, oneOf, useUrlPatch } from '../lib/urlState';
import DocumentsTable, { COLUMN_LABEL, SOURCE_ICON, isExportable, type ColumnKey } from './DocumentsTable';
import UploadPanel from './UploadPanel';
import { Btn, Card, FOCUS, useDismiss, useFocusTrap } from './ui';

const POLL_MS = 4000;
const FRESH_MS = 9000;
const SOURCES: DocumentSource[] = ['upload', 'whatsapp', 'email'];

type StatusFilter = 'all' | DocumentStatus | 'alerts';

const FILTERS: { key: StatusFilter; label: string; dot: string }[] = [
  { key: 'all', label: 'Todos', dot: '' },
  { key: 'review', label: STATUS_LABEL.review, dot: 'bg-status-warning' },
  { key: 'processing', label: STATUS_LABEL.processing, dot: 'bg-status-info' },
  { key: 'validated', label: STATUS_LABEL.validated, dot: 'bg-primary' },
  { key: 'approved', label: STATUS_LABEL.approved, dot: 'bg-status-success' },
  { key: 'exported', label: STATUS_LABEL.exported, dot: 'bg-text-muted' },
  { key: 'error', label: STATUS_LABEL.error, dot: 'bg-status-danger' },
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
  alerts: 'Con alertas',
};

const ORIGIN_HINT: Record<DocumentSource, string> = {
  upload: 'Arrastrar o elegir archivos',
  whatsapp: 'Documentos que llegan por WhatsApp',
  email: 'Documentos que llegan por correo',
};

function readStatus(raw: string | null): StatusFilter {
  return FILTERS.some((f) => f.key === raw) ? (raw as StatusFilter) : 'all';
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
  const filter = readStatus(sp.get('status'));
  const [search, setSearch] = useState(() => sp.get('q') ?? '');
  const query = useDeferredValue(search.trim());

  function setOrigin(next: DocumentSource | null) {
    replace((p) => {
      if (next) p.set('source', next);
      else p.delete('source');
    });
  }
  function setFilter(next: StatusFilter) {
    replace((p) => {
      if (next === 'all') p.delete('status');
      else p.set('status', next);
    });
  }
  function setPeriodChoice(next: number) {
    replace((p) => {
      p.set('days', String(next));
    });
  }

  useEffect(() => {
    const current = sp.get('q') ?? '';
    if (current === query) return;
    replace((p) => {
      if (query) p.set('q', query);
      else p.delete('q');
    });
  }, [query, replace, sp]);
  const [hiddenCols, setHiddenCols] = useState<ReadonlySet<ColumnKey>>(new Set());
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [panelOpen, setPanelOpen] = useState(true);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const notify = useCallback(
    (n: UploadNotice) => toast({ title: n.title, description: n.description, type: n.type }),
    [toast],
  );
  const uploads = useUploads({
    notify,
    onAccepted: (id) => {
      // A new document is only visible when nothing hides it: show everything again.
      setFilter('all');
      setSearch('');
      setOrigin(null);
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
  const { onDocuments } = uploads;

  const list = useQuery({
    queryKey: ['arconte', 'documents', { days, origin, q: query }],
    enabled: days !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const out = await arconteDocuments.list(
        {
          days: days as number,
          source: origin ?? undefined,
          q: query || undefined,
        },
        signal,
      );
      onDocuments(out.documents);
      return out;
    },
    refetchInterval: (q) => (q.state.data?.documents.some((d) => d.status === 'processing') ? POLL_MS : false),
  });

  const docs = useMemo(() => list.data?.documents ?? [], [list.data]);
  const visible = useMemo(() => {
    if (filter === 'all') return docs;
    if (filter === 'alerts') return docs.filter((d) => d.alertCount > 0);
    return docs.filter((d) => d.status === filter);
  }, [docs, filter]);

  const countOf = (key: StatusFilter): number => {
    if (key === 'all') return list.data?.total ?? 0;
    if (key === 'alerts') return docs.filter((d) => d.alertCount > 0).length;
    return list.data?.counts.byStatus[key] ?? 0;
  };

  const selected = useMemo(() => {
    const live = new Set(docs.filter(isExportable).map((d) => d.id));
    return new Set([...selectedIds].filter((id) => live.has(id)));
  }, [docs, selectedIds]);

  const readyToExport = list.data?.summary.readyToExport ?? 0;
  const exportCount = selected.size || readyToExport;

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
        description: `Los ${ids.length || readyToExport} documentos del archivo (${format.ext}) ahora figuran como exportados.`,
        type: 'success',
      });
      await queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] });
    } catch (err) {
      toast({
        title: 'No se pudo exportar',
        description: err instanceof Error ? err.message : 'Intentá de nuevo.',
        type: 'error',
      });
    } finally {
      setExporting(false);
    }
  }

  // ── Popovers ────────────────────────────────────────────────────────
  const [popover, setPopover] = useState<'filters' | 'columns' | null>(null);
  const closePopover = useCallback(() => setPopover(null), []);
  const popoverRef = useDismiss(popover !== null, closePopover);
  const filtersTrap = useFocusTrap<HTMLDivElement>(popover === 'filters');
  const columnsTrap = useFocusTrap<HTMLDivElement>(popover === 'columns');

  const base = list.data;
  const baseCount = base?.total ?? 0;
  const noFilters = filter === 'all' && !origin && !query;
  const periodLabel = PERIODS.find((p) => p.days === days)?.label ?? `Últimos ${days} días`;
  const truncated = base !== undefined && base.total > docs.length;

  function pickFiles(files: FileList | File[] | null) {
    const arr = files ? Array.from(files) : [];
    if (!arr.length) return;
    setPanelOpen(true);
    uploads.addFiles(arr);
  }

  const summary = base?.summary;

  // "/" focuses the search (as in every list of the app), unless the person is typing somewhere.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== '/' || ev.metaKey || ev.ctrlKey) return;
      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      ev.preventDefault();
      searchInput.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold tracking-tight text-text-main">Mesa de entrada</h1>
        <div className="flex items-center gap-3">
          <div ref={menuRef} className="relative">
            <Btn
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={exportCount === 0 || exporting}
              title="Exporta los documentos que tildaste, o todos los aprobados si no tildaste ninguno, y los marca como exportados"
              onClick={() => setMenuOpen((o) => !o)}
            >
              <Download className="size-4" aria-hidden="true" />
              <span>
                {selected.size
                  ? `Exportar seleccionados (${selected.size})`
                  : `Exportar aprobados (${readyToExport})`}
              </span>
              <ChevronDown className="size-4" aria-hidden="true" />
            </Btn>
            {menuOpen ? (
              <ul
                ref={menuTrap}
                role="menu"
                aria-label="Formato de exportación"
                className="absolute right-0 top-11 z-40 m-0 min-w-[340px] list-none rounded-xl border border-border-subtle bg-surface p-1 shadow-modal"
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
                      className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-alt ${FOCUS}`}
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
          <Btn variant="primary" onClick={() => fileInput.current?.click()}>
            + Subir documentos
          </Btn>
        </div>
      </div>

      <section aria-label="Ingreso de documentos" className="flex items-stretch gap-3">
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
            'flex min-w-0 flex-1 items-center gap-3 rounded-xl border-2 border-dashed px-4 py-2.5 transition-colors',
            dragging ? 'border-solid border-primary bg-primary-soft' : 'border-border-strong bg-surface',
          ].join(' ')}
        >
          <span aria-hidden="true" className="grid size-9 flex-none place-items-center rounded-full bg-primary-soft text-primary">
            <Upload className="size-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-base font-bold leading-[22px] tracking-tight">Soltá los documentos acá</h2>
            <p className="text-[13px] leading-[18px] text-text-muted">PDF, JPG, PNG o WEBP · hasta 4 MB por archivo</p>
          </div>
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
        </div>
        <Card role="group" aria-labelledby="arconte-origin-title" className="flex flex-none items-center gap-1 py-1.5 pl-3.5 pr-2">
          <h2 id="arconte-origin-title" className="whitespace-nowrap text-xs font-semibold text-text-muted">
            Filtrar por origen
          </h2>
          <div className="flex gap-1">
            {SOURCES.map((src) => {
              const Icon = SOURCE_ICON[src] ?? Upload;
              const n = base?.counts.bySource[src] ?? 0;
              const on = origin === src;
              return (
                <button
                  key={src}
                  type="button"
                  aria-pressed={on}
                  title={ORIGIN_HINT[src]}
                  onClick={() => setOrigin(on ? null : src)}
                  className={[
                    'flex min-h-10 items-center gap-2 rounded-lg border px-2.5 py-1 text-left hover:bg-surface-alt',
                    FOCUS,
                    on ? 'border-primary/40 bg-primary-soft' : 'border-transparent',
                  ].join(' ')}
                >
                  <span className={['grid size-7 place-items-center rounded-full', on ? 'bg-surface' : 'bg-surface-alt'].join(' ')}>
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <b className="whitespace-nowrap text-sm font-semibold">{SOURCE_LONG_LABEL[src]}</b>
                  <span
                    aria-label={`${n} documentos`}
                    className="rounded-md border border-border-subtle bg-surface-alt px-2 text-xs font-semibold leading-4 tabular-nums"
                  >
                    {n}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      </section>

      <Card aria-label="Documentos recibidos">
        <div className="relative z-10 flex items-center gap-3 border-b border-border-subtle bg-surface-workspace px-4 py-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-text-muted" aria-hidden="true" />
            <input
              ref={searchInput}
              type="search"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
              placeholder="Buscar en registros…  (atajo /)"
              aria-label="Buscar en registros"
              autoComplete="off"
              onKeyDown={(ev) => {
                if (ev.key === 'Escape') setSearch('');
              }}
              className={`h-9 w-full rounded-md border border-border-subtle bg-surface pl-9 pr-3 text-sm placeholder:text-text-muted ${FOCUS}`}
            />
          </div>
          <div ref={popoverRef} className="flex items-center gap-3">
            <div className="relative">
              <Btn
                aria-expanded={popover === 'filters'}
                aria-controls="arconte-popover-filters"
                className="!px-3 !text-xs"
                onClick={() => setPopover((p) => (p === 'filters' ? null : 'filters'))}
              >
                <Filter className="size-4" aria-hidden="true" />
                Filtros
              </Btn>
              {popover === 'filters' ? (
                <div
                  ref={filtersTrap}
                  id="arconte-popover-filters"
                  className="absolute right-0 top-11 z-40 min-w-[260px] rounded-xl border border-border-subtle bg-surface p-3 shadow-modal"
                >
                  <h3 className="mb-2 font-display text-sm font-bold">Filtros</h3>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">Recibidos</span>
                    <select
                      value={days ?? DEFAULT_DAYS}
                      onChange={(ev) => setPeriodChoice(Number(ev.target.value))}
                      className={`h-9 rounded-md border border-border-strong bg-surface px-2.5 text-sm ${FOCUS}`}
                    >
                      {PERIODS.map((p) => (
                        <option key={p.days} value={p.days}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}
            </div>
            <div className="relative">
              <Btn
                aria-expanded={popover === 'columns'}
                aria-controls="arconte-popover-columns"
                className="!px-3 !text-xs"
                onClick={() => setPopover((p) => (p === 'columns' ? null : 'columns'))}
              >
                <Columns3 className="size-4" aria-hidden="true" />
                Columnas
              </Btn>
              {popover === 'columns' ? (
                <div
                  ref={columnsTrap}
                  id="arconte-popover-columns"
                  className="absolute right-0 top-11 z-40 min-w-[260px] rounded-xl border border-border-subtle bg-surface p-3 shadow-modal"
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

        <div aria-label="Filtros activos" className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2">
          <span className="inline-flex items-center rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium">
            Recibidos: {periodLabel}
          </span>
          {origin ? (
            <button
              type="button"
              aria-label={`Quitar filtro de origen ${SOURCE_LABEL[origin]}`}
              onClick={() => setOrigin(null)}
              className={`inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium hover:border-primary/40 ${FOCUS}`}
            >
              Origen: {SOURCE_LABEL[origin]}
              <X className="size-3 text-text-muted" aria-hidden="true" />
            </button>
          ) : null}
          {query ? (
            <button
              type="button"
              aria-label={`Quitar búsqueda «${query}»`}
              onClick={() => setSearch('')}
              className={`inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium hover:border-primary/40 ${FOCUS}`}
            >
              Búsqueda: {query}
              <X className="size-3 text-text-muted" aria-hidden="true" />
            </button>
          ) : null}
          {origin || query ? (
            <button
              type="button"
              onClick={() => {
                setOrigin(null);
                setSearch('');
              }}
              className="rounded px-1 text-xs font-semibold text-primary hover:underline"
            >
              Limpiar
            </button>
          ) : null}
        </div>

        <nav aria-label="Estados" className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2.5">
          {FILTERS.map((f) => (
            <span key={f.key} className="contents">
              {f.key === 'alerts' ? <span aria-hidden="true" className="mx-1 h-5 w-px bg-border-subtle" /> : null}
              <button
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={[
                  'inline-flex min-h-8 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors',
                  FOCUS,
                  filter === f.key
                    ? 'border-primary bg-primary text-white'
                    : 'border-border-subtle bg-surface hover:border-primary/40',
                ].join(' ')}
              >
                {f.dot ? (
                  <span
                    aria-hidden="true"
                    className={['size-2 rounded-full', f.dot, filter === f.key ? 'ring-2 ring-white' : ''].join(' ')}
                  />
                ) : null}
                <span>{f.label}</span>
                <span className={['tabular-nums', filter === f.key ? 'text-white' : 'text-text-muted'].join(' ')}>
                  {countOf(f.key)}
                </span>
              </button>
            </span>
          ))}
        </nav>

        {list.isError ? (
          <div role="alert" className="px-4 py-16 text-center">
            <h3 className="text-lg text-text-muted">No se pudieron cargar los documentos.</h3>
            <p className="mb-4 mt-1 text-sm">{list.error instanceof Error ? list.error.message : ''}</p>
            <Btn onClick={() => void list.refetch()}>Reintentar</Btn>
          </div>
        ) : list.isPending ? (
          <p role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
            Cargando documentos…
          </p>
        ) : visible.length > 0 ? (
          <DocumentsTable
            docs={visible}
            hidden={hiddenCols}
            selected={selected}
            fresh={fresh}
            threshold={threshold}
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
        ) : (
          <div className="min-h-64 px-4 py-16 text-center" data-testid="arconte-empty">
            <h3 className="text-lg leading-7 text-text-muted">
              {baseCount === 0 && noFilters && days === 365
                ? 'Todavía no hay documentos.'
                : docs.length === 0
                  ? 'No se recibieron documentos con estos filtros.'
                  : 'No hay documentos en este estado.'}
            </h3>
            <p className="mb-4 mt-1 text-sm">
              Filtros activos: {FILTER_NAME[filter]}
              {origin ? ` · origen ${SOURCE_LABEL[origin]}` : ''}
              {query ? ` · búsqueda «${query}»` : ''} · {periodLabel}. Ampliá la búsqueda o subí un documento para ver
              Arconte en acción.
            </p>
            <div className="flex justify-center gap-2">
              {filter !== 'all' || origin || query ? (
                <Btn
                  onClick={() => {
                    setFilter('all');
                    setOrigin(null);
                    setSearch('');
                  }}
                >
                  Ver todos los estados
                </Btn>
              ) : null}
              {days !== 365 ? <Btn onClick={() => setPeriodChoice(365)}>Ampliar al último año</Btn> : null}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 border-t border-border-subtle px-4 py-3.5 text-xs leading-4 text-text-muted">
          <span>
            <b className="font-semibold tabular-nums text-text-main">{visible.length}</b>{' '}
            {visible.length === 1 ? 'documento' : 'documentos'}
          </span>
          {summary ? (
            <span>
              <b className="font-semibold tabular-nums text-text-main">{summary.toReview}</b> para revisar ·{' '}
              <b className="font-semibold tabular-nums text-text-main">{summary.readyToExport}</b> listos para exportar ·{' '}
              <b className="font-semibold tabular-nums text-text-main">{summary.straightThroughPct}%</b> pasan sin que
              nadie los toque
            </span>
          ) : null}
          {truncated ? (
            <span>Mostrando los {docs.length} más recientes de {base?.total}: acotá el período o buscá.</span>
          ) : null}
        </div>
      </Card>

      {panelOpen ? <UploadPanel items={uploads.items} onClose={() => setPanelOpen(false)} /> : null}
    </div>
  );
}
