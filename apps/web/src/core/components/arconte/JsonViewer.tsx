'use client';

import { useState } from 'react';

/**
 * `JsonViewer` — renders a JSON value with a tree/raw toggle.
 *
 * The toggle is opt-in: tree is the default and is what most users want.
 * Power users can switch to raw to copy/paste the exact JSON.
 */

interface JsonViewerProps {
  data: unknown;
  defaultMode?: 'tree' | 'raw';
}

function valLabel(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `Array(${v.length})`;
  if (typeof v === 'object') return `Object(${Object.keys(v as object).length})`;
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}

function JsonNode({ label, value }: { label: string; value: unknown }) {
  const entries =
    value !== null && typeof value === 'object'
      ? Array.isArray(value)
        ? (value as unknown[]).map((v, i) => [String(i), v] as const)
        : Object.entries(value as Record<string, unknown>)
      : null;

  if (!entries || entries.length === 0) {
    return (
      <div className="ml-4 py-0.5">
        <span className="text-amber-200">{label}:</span>{' '}
        <span className="text-slate-200">{valLabel(value)}</span>
      </div>
    );
  }

  return (
    <details className="ml-0" open>
      <summary className="cursor-pointer">
        <span className="text-amber-200">{label}</span>{' '}
        <span className="text-slate-200">{valLabel(value)}</span>
      </summary>
      <div className="ml-4 border-l border-slate-600 pl-2.5">
        {entries.map(([k, v]) => (
          <JsonNode key={k} label={k} value={v} />
        ))}
      </div>
    </details>
  );
}

export function JsonViewer({ data, defaultMode = 'tree' }: JsonViewerProps) {
  const [mode, setMode] = useState<'tree' | 'raw'>(defaultMode);
  const tabBtn =
    'rounded-full border border-border-subtle bg-transparent px-3 py-1.5 text-xs font-semibold text-text-muted cursor-pointer transition-colors hover:text-text-main';
  const tabActive = 'bg-primary text-white border-primary';

  return (
    <div className="flex flex-col gap-2">
      <div role="tablist" aria-label="Modo de visualización" className="inline-flex w-fit rounded-full border border-border-subtle bg-surface-alt p-0.5">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'tree'}
          className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
            mode === 'tree' ? tabActive : 'text-text-muted'
          }`}
          onClick={() => setMode('tree')}
        >
          Vista
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'raw'}
          className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
            mode === 'raw' ? tabActive : 'text-text-muted'
          }`}
          onClick={() => setMode('raw')}
        >
          JSON crudo
        </button>
      </div>
      {mode === 'tree' ? (
        <div className="rounded-xl border border-slate-700 bg-[#0f1430] p-3.5 text-[0.82rem] text-slate-100 overflow-auto max-h-[420px]">
          <JsonNode label="root" value={data} />
        </div>
      ) : (
        <pre className="rounded-xl border border-slate-700 bg-[#0f1430] p-3.5 text-[0.82rem] text-slate-100 overflow-auto max-h-[420px] whitespace-pre-wrap">
          {JSON.stringify(data, null, 2)}
        </pre>
      )}
    </div>
  );
}
