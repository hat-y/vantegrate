'use client';

/**
 * HistoryDrawer — right-side animated drawer that shows past runs of
 * the comparator.
 *
 * Part of the `redesign-comparator` change (PR-1). Extracts what
 * used to be an inline collapsible panel inside `RunsCard` into a
 * focused side-drawer, mirroring the layout language introduced by
 * the mockup (`ab-comparator.html`).
 *
 * Responsibilities:
 *   - Always mounted: the backdrop and the aside stay in the DOM,
 *     and CSS transitions handle the in/out animation. This avoids
 *     the `react-hooks/set-state-in-effect` warning (we do not call
 *     setState synchronously inside an effect to drive animation).
 *   - 3-way dismissal: close button (X), click on the backdrop,
 *     `Escape` key.
 *   - Focus management: focus the close button on open; restore
 *     the previously-focused element on close.
 *   - `inert` while closed: keeps the drawer content out of the
 *     accessibility tree when invisible.
 *
 * State management for each row (expanded, detail, loadingDetail,
 * detailError) stays inside the local `HistoryRow` component.
 *
 * No third-party deps. All icons are inline SVG.
 */

import { useEffect, useRef, useState } from 'react';
import type { Run } from './state';
import type { RunDetail } from './api';

export interface HistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  runs: Run[];
  loading: boolean;
  error: string | null;
  /**
   * Lazy-loads the full backend run detail. May return `null` (404),
   * a `RunDetail`, or `{ error: string }` depending on upstream
   * behavior — see `comparatorApi.getRun`.
   */
  loadDetail: (
    serverRunId: string,
  ) => Promise<RunDetail | { error: string } | null>;
}

export default function HistoryDrawer({
  open,
  onClose,
  runs,
  loading,
  error,
  loadDetail,
}: HistoryDrawerProps) {
  const closeBtn = useRef<HTMLButtonElement>(null);

  // Focus management: focus the close button when the drawer opens;
  // restore the previously-focused element when it closes.
  useEffect(() => {
    if (!open) return;
    const previouslyFocused =
      typeof document !== 'undefined'
        ? (document.activeElement as HTMLElement | null)
        : null;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, [open, onClose]);

  return (
    <div
      className={`fixed inset-0 z-[60] flex transition-opacity duration-200 ease-out ${
        open ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
      role="dialog"
      aria-modal={open ? 'true' : 'false'}
      aria-label="Historial de corridas"
      // `inert` is supported by React 19 as an HTML attribute. It
      // removes the subtree from the accessibility tree and makes
      // it non-interactive while the drawer is closed, without
      // having to unmount the children.
      inert={!open}
    >
      <button
        type="button"
        aria-label="Cerrar"
        onClick={onClose}
        tabIndex={open ? 0 : -1}
        className="absolute inset-0 bg-slate-900/30"
      />
      <aside
        className={`ml-auto h-full w-full sm:w-[420px] bg-surface border-l border-border-subtle shadow-2xl transition-transform duration-200 ease-out ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <header className="px-lg py-4 border-b border-border-subtle flex items-center justify-between bg-surface">
          <h2 className="font-display text-base font-bold text-text-main">
            Historial
          </h2>
          <button
            ref={closeBtn}
            type="button"
            onClick={onClose}
            aria-label="Cerrar historial"
            tabIndex={open ? 0 : -1}
            className="text-text-muted hover:text-text-main p-1.5 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <CloseIcon />
          </button>
        </header>
        <div className="p-lg flex flex-col gap-2 overflow-y-auto h-[calc(100%-3.75rem)]">
          {loading ? (
            <p className="text-xs text-text-muted">Cargando…</p>
          ) : null}
          {error ? (
            <p className="text-xs text-red-500">{error}</p>
          ) : null}
          {!loading && !error && runs.length === 0 ? (
            <p className="text-xs text-text-muted">Sin corridas previas.</p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {runs.map((r) => (
              <HistoryRow key={r.id} run={r} loadDetail={loadDetail} />
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}

function CloseIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

/**
 * `HistoryRow` — collapsible row for one past run.
 *
 * A verbatim port of the row that used to live inline inside
 * `RunsCard`. The only adaptation for the drawer is that the
 * `loadDetail` callback is injected via prop instead of a direct
 * `comparatorApi.getRun` import (keeps the drawer unit-testable).
 */
function HistoryRow({
  run,
  loadDetail,
}: {
  run: Run;
  loadDetail: HistoryDrawerProps['loadDetail'];
}) {
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const serverRunId = run.serverRunId ?? run.id;

  async function toggle() {
    const willExpand = !expanded;
    setExpanded(willExpand);
    if (willExpand && !detail && !detailError && !loadingDetail) {
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const d = await loadDetail(serverRunId);
        if (d === null) {
          setDetailError('Run no encontrado en el backend.');
        } else if ('error' in d) {
          setDetailError(`Backend: ${d.error}`);
        } else {
          setDetail(d);
        }
      } catch (err: unknown) {
        setDetailError('Error al recuperar los detalles del historial. Intenta nuevamente.');
      } finally {
        setLoadingDetail(false);
      }
    }
  }

  // Parse scores jsonb from a judge verdict into a normalized form.
  function normalizeScores(scores: unknown): Array<{ i: number; score: number | null }> {
    if (!Array.isArray(scores)) return [];
    const out: Array<{ i: number; score: number | null }> = [];
    for (const entry of scores) {
      if (
        entry &&
        typeof entry === 'object' &&
        'i' in entry &&
        typeof (entry as { i: unknown }).i === 'number'
      ) {
        const i = (entry as { i: number }).i;
        const s = (entry as { score?: unknown }).score;
        const score = typeof s === 'number' ? s : null;
        out.push({ i, score });
      }
    }
    return out;
  }

  return (
    <li className="bg-surface-alt rounded-lg border border-border-subtle">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="w-full text-left p-3 hover:bg-surface/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-text-main truncate max-w-[400px]">
              {run.question || '(sin pregunta)'}
            </span>
            <span className="text-[10px] text-text-muted font-mono">
              {new Date(run.createdAt).toLocaleString()} · {run.mode} · {run.results.length} modelos
            </span>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="text-[10px] font-mono text-text-muted">
              {expanded ? '▾' : '▸'} {serverRunId.slice(0, 12)}…
            </span>
            {run.bankRunId ? (
              <span className="text-[10px] font-mono text-text-muted">bank: {run.bankRunId.slice(0, 12)}…</span>
            ) : null}
          </div>
        </div>
      </button>

      {expanded ? (
        <div className="px-3 pb-3 pt-1 border-t border-border-subtle flex flex-col gap-3">
          {loadingDetail ? (
            <p className="text-xs text-text-muted">⏳ Cargando detalle…</p>
          ) : null}
          {detailError ? (
            <p className="text-xs text-red-500">⚠️ {detailError}</p>
          ) : null}
          {detail ? (
            <>
              <div>
                <h4 className="text-xs font-semibold text-text-main mb-1">
                  Respuestas ({detail.results.length})
                </h4>
                <div className="flex flex-col gap-1">
                  {detail.results.map((r) => (
                    <div
                      key={r.resultId}
                      className={
                        'p-2 rounded-lg border text-xs ' +
                        (r.isError
                          ? 'border-red-200 bg-red-50 text-red-700'
                          : detail.humanWinner?.model === r.model
                            ? 'border-primary bg-primary-soft'
                            : 'border-border-subtle bg-surface')
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold truncate">{r.model}</span>
                        <span className="text-text-muted">
                          {(r.latencyMs ?? 0) > 0 ? `${(r.latencyMs! / 1000).toFixed(2)} s` : '—'}
                          {' · '}
                          {r.promptTokens ?? '?'}/{r.completionTokens ?? '?'} tok
                          {r.costUsd != null ? ` · $${Number(r.costUsd).toFixed(4)}` : ''}
                          {detail.humanWinner?.model === r.model ? ' · 🧑' : ''}
                          {r.isError ? ' · ⚠️ error' : ''}
                        </span>
                      </div>
                      {r.response ? (
                        <pre className="mt-1 whitespace-pre-wrap break-words text-text-main font-sans">
                          {r.response.length > 600
                            ? r.response.slice(0, 600) + '…'
                            : r.response}
                        </pre>
                      ) : (
                        <p className="mt-1 italic text-text-muted">(sin respuesta)</p>
                      )}
                      {r.toolsCalled && r.toolsCalled.length > 0 ? (
                        <p className="mt-1 text-text-muted">
                          tools: {r.toolsCalled.join(', ')}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              {detail.judges.length > 0 ? (
                <div>
                  <h4 className="text-xs font-semibold text-text-main mb-1">
                    Jueces ({detail.judges.length})
                  </h4>
                  <div className="flex flex-col gap-1">
                    {detail.judges.map((j) => {
                      const scores = normalizeScores(j.scores);
                      return (
                        <div
                          key={j.judgeId}
                          className="p-2 rounded-lg border border-border-subtle bg-surface text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold truncate">{j.judgeModel}</span>
                            {j.winnerModel ? (
                              <span className="text-primary font-semibold">
                                → {j.winnerModel}
                              </span>
                            ) : null}
                          </div>
                          {j.reason ? (
                            <p className="mt-1 text-text-main">{j.reason}</p>
                          ) : null}
                          {scores.length > 0 ? (
                            <p className="mt-1 text-text-muted font-mono">
                              {scores
                                .map((s) => `${s.i}:${s.score ?? '—'}`)
                                .join('  ')}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {detail.humanWinner ? (
                <p className="text-xs text-primary font-semibold">
                  Tu mejor: {detail.humanWinner.model}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
