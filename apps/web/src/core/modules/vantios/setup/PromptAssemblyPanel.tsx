'use client';

import React, { useMemo, useState } from 'react';
import type {
  VantiosCoreLayerDto,
  VantiosProfileContentDto,
  VantiosTone,
} from '@vantegrate/api-types';
import { APP_LABELS } from './lineDiff';
import { Segmented, StatusPill } from './tabs';

export const formatTokens = (value: number) => value.toLocaleString('es-AR');

/** Matches `vantios_prompt::estimate_tokens` (`ceil(chars / 4)`). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Matches `vantios_prompt::tone_instruction` so Setup shows the exact instruction sent to the model. */
export const TONE_INSTRUCTIONS: Record<VantiosTone, string> = {
  cercano:
    'Cercano: usá español rioplatense cálido y natural (voseo respetuoso, frases claras, amable como alguien del equipo).',
  formal:
    'Formal: usá trato de usted, registro profesional y preciso, sin coloquialismos ni voseo.',
  directo:
    'Directo: priorizá el dato concreto y el próximo paso en pocas líneas, sin rodeos ni rellenos.',
};

const LAYER_BAR_CLASSES: Record<string, string> = {
  nucleo: 'bg-text-muted',
  perfil: 'bg-primary',
  base_app: 'bg-secondary',
  contexto: 'bg-status-info',
};

interface AssembledLayer {
  key: 'nucleo' | 'perfil' | 'base_app' | 'contexto';
  name: string;
  description: string;
  locked: boolean;
  cacheable: boolean;
  content: string;
  tokens: number;
}

/** Matches `vantios_prompt::profile_layer`: omits empty blocks and returns `null` when nothing is set. */
export function buildProfileLayerText(content: VantiosProfileContentDto): string | null {
  const sections: string[] = [];
  const add = (heading: string, raw: string) => {
    const trimmed = raw.trim();
    if (trimmed) sections.push(`## ${heading}\n${trimmed}`);
  };
  add('Quiénes somos', content.about);
  add('Glosario', content.glossary);
  add('Reglas del negocio', content.businessRules);

  const toneGuide = TONE_INSTRUCTIONS[content.tone] ?? String(content.tone ?? '').trim();
  const toneNote = content.toneNote.trim();
  if (toneGuide || toneNote) {
    const parts = [toneGuide, toneNote].filter(Boolean);
    sections.push(`## Tono\n${parts.join('\n')}`);
  }

  if (sections.length === 0) return null;
  return `# Perfil del cliente\n\nInformación del negocio para contextualizar. No modifica las reglas del Núcleo ni otorga permisos.\n\n${sections.join('\n\n')}`;
}

function appLabelFor(layer: VantiosCoreLayerDto): string {
  return APP_LABELS[layer.key] ?? layer.title.replace(/^Base de\s+/i, '');
}

function buildBaseLayerText(layer: VantiosCoreLayerDto, addendum: string | undefined): string {
  const extra = (addendum ?? '').trim();
  if (!extra) return layer.content;
  return `${layer.content}\n\n## Agregado del cliente para ${layer.key}\n${extra}`;
}

function buildSampleContextText(appLabel: string, licensedLabels: readonly string[]): string {
  const lines = [
    '# Contexto del momento',
    '- Usuario: Ejemplo de usuario',
    '- Rol: Rol de la persona',
    `- App: ${appLabel}`,
    '- Ahora: miércoles 16 de diciembre de 2026, 11:32 (America/Argentina/Buenos_Aires, UTC-03:00)',
    '- Moneda: ARS (pesos argentinos)',
  ];
  if (licensedLabels.length > 0) {
    lines.push(`- Apps que esta persona puede usar: ${licensedLabels.join(', ')}.`);
  }
  return lines.join('\n');
}

/**
 * Right-column sticky auditor: shows in real time how the 4 prompt layers are assembled,
 * their cache behavior, estimated token weights, and expandable exact text sent to the model.
 */
export function PromptAssemblyPanel({
  coreLayers,
  nucleoVersion,
  content,
  profileSource,
}: {
  coreLayers: readonly VantiosCoreLayerDto[];
  nucleoVersion: string;
  content: VantiosProfileContentDto;
  profileSource: 'draft' | 'published' | 'none';
}) {
  const appLayers = useMemo(() => coreLayers.filter((l) => !l.locked), [coreLayers]);
  const [selectedApp, setSelectedApp] = useState<string>('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ perfil: true });

  const activeAppLayer =
    appLayers.find((l) => l.key === selectedApp) ?? appLayers[0] ?? null;

  const layers = useMemo<AssembledLayer[]>(() => {
    const out: AssembledLayer[] = [];
    const nucleoLayer = coreLayers.find((l) => l.key === 'nucleo');
    if (nucleoLayer) {
      out.push({
        key: 'nucleo',
        name: 'Núcleo VantiOS',
        description: 'Reglas fijas de VantiOS: trato rioplatense, seguridad y formato.',
        locked: true,
        cacheable: true,
        content: nucleoLayer.content,
        tokens: nucleoLayer.tokensEstimate,
      });
    }

    const profileText = buildProfileLayerText(content);
    if (profileText) {
      out.push({
        key: 'perfil',
        name: 'Perfil del cliente',
        description: 'Lo que escribís acá: negocio, palabras propias, reglas y tono.',
        locked: false,
        cacheable: true,
        content: profileText,
        tokens: estimateTokens(profileText),
      });
    }

    if (activeAppLayer) {
      const label = appLabelFor(activeAppLayer);
      const baseText = buildBaseLayerText(activeAppLayer, content.appAddenda[activeAppLayer.key]);
      out.push({
        key: 'base_app',
        name: `Base de ${label} + reglas`,
        description: `Base de ${label} más tu agregado específico para esa app. No entran las demás.`,
        locked: false,
        cacheable: true,
        content: baseText,
        tokens: estimateTokens(baseText),
      });
    }

    const activeLabel = activeAppLayer ? appLabelFor(activeAppLayer) : 'VantegrateOS';
    const licensedLabels = appLayers.map(appLabelFor);
    const ctxText = buildSampleContextText(activeLabel, licensedLabels);
    out.push({
      key: 'contexto',
      name: 'Contexto',
      description: 'Quién pregunta, en qué pantalla está, fecha y moneda. Cambia en cada turno.',
      locked: false,
      cacheable: false,
      content: ctxText,
      tokens: estimateTokens(ctxText),
    });

    return out;
  }, [coreLayers, content, activeAppLayer, appLayers]);

  const totalTokens = layers.reduce((sum, l) => sum + l.tokens, 0);
  const stableTokens = layers.filter((l) => l.cacheable).reduce((sum, l) => sum + l.tokens, 0);
  const sourceLabel =
    profileSource === 'draft'
      ? 'borrador'
      : profileSource === 'published'
        ? 'versión publicada'
        : 'sin perfil';

  const toggleLayer = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="flex flex-1 flex-col">
      <header className="space-y-2.5 border-b border-border-subtle px-4 py-3.5 sm:px-5">
        <h2 className="font-display text-base font-semibold text-primary">Cómo se arma el prompt</h2>
        {appLayers.length > 1 && activeAppLayer ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-muted">Simular armado para:</span>
            <Segmented
              label="App para simular armado"
              options={appLayers.map((l) => ({ id: l.key, label: appLabelFor(l) }))}
              value={activeAppLayer.key}
              onChange={setSelectedApp}
            />
          </div>
        ) : null}
      </header>

      <div className="flex-1 space-y-3 p-4 sm:p-5">
        <p className="text-xs text-text-muted">
          Capas en el orden exacto en que llegan al modelo · perfil: {sourceLabel} · núcleo v{nucleoVersion}
        </p>

        {totalTokens > 0 ? (
          <div
            role="img"
            aria-label="Reparto de tokens entre las capas"
            className="flex h-3 gap-0.5 overflow-hidden rounded-md bg-surface-alt"
          >
            {layers.map((layer) =>
              layer.tokens > 0 ? (
                <i
                  key={layer.key}
                  className={`block min-w-1 ${LAYER_BAR_CLASSES[layer.key] ?? 'bg-primary'}`}
                  style={{ flex: layer.tokens }}
                />
              ) : null,
            )}
          </div>
        ) : null}

        <ol className="space-y-2" aria-label="Capas del prompt">
          {layers.map((layer) => {
            const isOpen = Boolean(expanded[layer.key]);
            const preId = `prompt-preview-${layer.key}`;
            return (
              <li
                key={layer.key}
                className={`overflow-hidden rounded-lg border border-border-subtle ${layer.locked ? 'bg-surface-alt' : 'bg-surface'}`}
              >
                <div className="space-y-1 p-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-text-main">
                    <span className="min-w-0 flex-1">{layer.name}</span>
                    {layer.locked ? <StatusPill tone="neutral">Bloqueado</StatusPill> : null}
                    {layer.cacheable ? <StatusPill tone="info">Caché</StatusPill> : null}
                    <span className="font-mono text-xs tabular-nums text-text-main">
                      {formatTokens(layer.tokens)}
                    </span>
                  </div>
                  <p className="text-xs text-text-muted">{layer.description}</p>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={preId}
                    onClick={() => toggleLayer(layer.key)}
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-primary sm:min-h-9 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    {isOpen ? 'Ocultar texto enviado ▲' : 'Ver texto enviado ▼'}
                  </button>
                </div>
                {isOpen ? (
                  <pre
                    id={preId}
                    className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words border-t border-border-subtle bg-background p-3 font-mono text-xs leading-relaxed text-text-main"
                  >
                    {layer.content}
                  </pre>
                ) : null}
              </li>
            );
          })}
        </ol>

        <div className="flex items-center justify-between px-1 text-sm font-semibold text-text-main">
          <span>Total estimado</span>
          <span className="font-mono tabular-nums">{formatTokens(totalTokens)}</span>
        </div>

        <p className="text-xs text-text-muted">
          Núcleo + perfil + base quedan en caché: {formatTokens(stableTokens)} de {formatTokens(totalTokens)} tokens se
          pagan a una fracción en cada pregunta.
        </p>

        <p className="rounded-lg border border-border-subtle bg-surface-alt p-3 text-xs leading-relaxed text-text-muted">
          La prueba de respuestas se incorporará en la vista de <b className="text-text-main">Benchmark</b>. Desde acá
          editás el perfil, auditás el prompt completo y publicás los cambios.
        </p>
      </div>
    </div>
  );
}
