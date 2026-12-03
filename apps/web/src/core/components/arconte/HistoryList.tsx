'use client';

import { MetricsCards } from './MetricsCards';
import { JsonViewer } from './JsonViewer';
import type { RunListItem, RunDetail } from '@/core/lib/arconte/backend';

interface HistoryListProps {
  runs: RunListItem[];
  loading?: boolean;
  onSelectRun?: (runId: string) => void;
  expandedRunId?: string | null;
  selectedRun?: RunDetail | null;
  expandedLoading?: boolean;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'ahora';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  return `hace ${d} d`;
}

export function HistoryList({
  runs,
  loading,
  onSelectRun,
  expandedRunId,
  selectedRun,
  expandedLoading,
}: HistoryListProps) {
  if (loading) {
    return <p className="text-xs text-text-muted">Cargando historial…</p>;
  }
  if (runs.length === 0) {
    return <p className="text-xs text-text-muted">Sin ejecuciones previas.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-text-main uppercase tracking-wider">
        Historial
      </h3>
      <ul className="flex flex-col gap-2">
        {runs.map((run) => {
          const isExpanded = expandedRunId === run.runId;
          const shortId = run.runId.length > 12 ? run.runId.slice(0, 12) + '…' : run.runId;
          return (
            <li
              key={run.runId}
              data-testid="arconte-history-item"
              className="bg-surface-alt rounded-lg border border-border-subtle"
            >
              <button
                type="button"
                onClick={() => onSelectRun?.(run.runId)}
                aria-expanded={isExpanded}
                className="w-full text-left p-3 hover:bg-surface/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-col min-w-0">
                    <span className="text-sm font-semibold text-text-main font-mono truncate">
                      {shortId}
                    </span>
                    <span className="text-[10px] text-text-muted">
                      {timeAgo(run.runTs)} · {run.models.join(', ')}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-text-muted shrink-0">
                    {isExpanded ? '▾' : '▸'}
                  </span>
                </div>
              </button>

              {isExpanded ? (
                <div
                  data-testid="arconte-history-detail"
                  className="px-3 pb-3 pt-1 border-t border-border-subtle flex flex-col gap-3"
                >
                  {expandedLoading ? (
                    <p className="text-xs text-text-muted">
                      Cargando detalle…
                    </p>
                  ) : selectedRun ? (
                    <>
                      {selectedRun.results.map((r) => (
                        <div
                          key={r.resultId}
                          className={`rounded-xl border p-4 ${
                            r.isError
                              ? 'border-red-300 bg-red-50'
                              : 'border-border-subtle bg-surface'
                          }`}
                        >
                          {r.isError ? (
                            <p className="text-sm text-red-700">
                              Error en {r.model}
                            </p>
                          ) : (
                            <>
                              <MetricsCards
                                modelName={r.model}
                                costUsd={r.costUsd}
                                promptTokens={r.promptTokens}
                                completionTokens={r.completionTokens}
                                latencyMs={r.latencyMs}
                              />
                              <div className="mt-3">
                                <JsonViewer data={r.response} />
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                    </>
                  ) : (
                    <p className="text-xs text-text-muted">
                      No se pudo cargar el detalle.
                    </p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
