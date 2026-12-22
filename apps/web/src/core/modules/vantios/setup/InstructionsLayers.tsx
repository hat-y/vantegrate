'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { VantiosCoreLayerDto, VantiosReviewDto } from '@vantegrate/api-types';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { formatTokens as n } from './PromptAssemblyPanel';
import { StatusPill } from './tabs';
import { Section, btn } from './ui';

export function ReviewPanel({
  review,
  hasDraft,
  failed,
  onRetry,
}: {
  review: VantiosReviewDto | null;
  hasDraft: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  return (
    <Section id="checks" title="Revisión antes de publicar" description="Se actualiza mientras escribís.">
      <div aria-live="polite">
        {!hasDraft ? (
          <p className="text-sm text-text-muted">Todavía no hay cambios para revisar.</p>
        ) : !review && failed ? (
          <LoadFailure message="No se pudo revisar el borrador." onRetry={onRetry} />
        ) : !review ? (
          <p className="text-sm text-text-muted">Revisando…</p>
        ) : (
          <ul className="space-y-2" aria-label="Resultados de la revisión">
            {review.checks.map((check, i) => {
              const warn = (check.severity as string) === 'warning';
              const ok = (check.severity as string) === 'ok';
              return (
                <li
                  key={i}
                  className={`rounded-lg border p-3 text-sm ${
                    warn
                      ? 'border-status-warning/40 bg-status-warning/10 text-text-main'
                      : 'border-border-subtle text-text-main'
                  }`}
                >
                  <span className={`mr-2 font-semibold ${warn ? 'text-status-warning' : ok ? 'text-status-success' : 'text-status-info'}`}>
                    {warn ? 'Aviso:' : ok ? 'Bien:' : 'Info:'}
                  </span>
                  {check.message}
                  {check.excerpt ? (
                    <q className="mt-1 block font-mono text-xs text-text-muted">{check.excerpt}</q>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0 fill-none stroke-current stroke-2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

/**
 * «Lo que ya trae VantiOS» (S23): the fixed read-only layers every client shares (core + licensed
 * app bases), showing their exact prompt text, estimated token count and copy action.
 */
export function CommonLayers({ coreLayers }: { coreLayers: readonly VantiosCoreLayerDto[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const toggle = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const copyContent = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <Section
      id="trae"
      title="Lo que ya trae VantiOS"
      description="Viene igual para todos los clientes y no se edita desde acá. Lo tuyo se suma encima."
    >
      <ul className="space-y-2" aria-label="Capas comunes de VantiOS">
        {coreLayers.map((layer) => {
          const isOpen = Boolean(expanded[layer.key]);
          const preId = `core-layer-text-${layer.key}`;
          return (
            <li
              key={layer.key}
              className="overflow-hidden rounded-lg border border-border-subtle bg-surface-alt"
            >
              <div className="flex flex-wrap items-start gap-3 p-3">
                <span className="mt-0.5 text-text-muted">
                  <LockIcon />
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <h3 className="font-semibold text-text-main">{layer.title}</h3>
                  <p className="text-text-muted">{layer.description}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={btn}
                      aria-expanded={isOpen}
                      aria-controls={preId}
                      onClick={() => toggle(layer.key)}
                    >
                      {isOpen ? 'Ocultar texto completo' : 'Ver texto completo'}
                    </button>
                    <button
                      type="button"
                      className={btn}
                      aria-label={`Copiar texto de ${layer.title}`}
                      onClick={() => copyContent(layer.key, layer.content)}
                    >
                      {copiedKey === layer.key ? '¡Copiado!' : 'Copiar'}
                    </button>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <StatusPill tone="neutral">{layer.locked ? 'Bloqueado' : 'Solo lectura'}</StatusPill>
                  <span className="text-xs tabular-nums text-text-muted">~{n(layer.tokensEstimate)} tokens</span>
                </div>
              </div>
              {isOpen ? (
                <pre
                  id={preId}
                  className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words border-t border-border-subtle bg-surface p-4 font-mono text-xs text-text-main"
                >
                  {layer.content}
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-text-muted">
        Acá ves el texto exacto y el peso estimado en tokens de cada capa fija (solo lectura para administradores). Las
        herramientas que el modelo ve dependen de los permisos de quien pregunta; ninguna instrucción puede sumarlas.
      </p>
    </Section>
  );
}
