'use client';

import { MetricsCards } from './MetricsCards';
import { JsonViewer } from './JsonViewer';
import type { RunResult } from '@/core/hooks/arconte/useProcessDocument';

export interface RunResultsTableProps {
  results: RunResult[];
}

export function RunResultsTable({ results }: RunResultsTableProps) {
  if (results.length === 0) return null;

  return (
    <div data-testid="arconte-results-table" className="flex flex-col gap-4">
      {results.map((r, i) => (
        <div
          key={i}
          className={`rounded-xl border p-4 ${
            r.ok
              ? 'border-border-subtle bg-surface'
              : 'border-red-300 bg-red-50'
          }`}
        >
          {r.ok ? (
            <>
              <MetricsCards
                modelName={r.procesamiento.modelo}
                costUsd={r.procesamiento.costo_usd}
                promptTokens={r.procesamiento.tokens_entrada}
                completionTokens={r.procesamiento.tokens_salida}
                latencyMs={r.procesamiento.latencia_ms}
              />
              <div className="mt-3">
                <JsonViewer data={r.documento} />
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold text-red-900">Error</p>
              <p className="text-sm text-red-700">
                {r.error?.message ?? 'Error desconocido'}
              </p>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
