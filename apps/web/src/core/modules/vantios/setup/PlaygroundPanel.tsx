'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosPromptReportDto } from '@vantegrate/api-types';
import type { ChatMessage } from '../chatTypes';
import { MessageRow } from '../MessageRow';
import '../vantios.css';
import { PERMISSION_SETS_KEY, vantiosAdmin } from './adminClient';
import { applyPlaygroundEvent, emptyAnswer, runPlayground } from './playgroundStream';
import { Field, Section, btn, btnPrimary, inputClass } from './ui';

const APP_CHOICES = [
  { value: '', label: 'La del cliente por defecto' },
  { value: 'arconte', label: 'Arconte' },
  { value: 'sellium', label: 'Sellium' },
];
const noop = () => undefined;
const n = (value: number) => value.toLocaleString('es-AR');

function PromptReport({ report }: { report: VantiosPromptReportDto }) {
  const source =
    report.profileSource === 'draft'
      ? 'el borrador'
      : report.profileSource === 'published'
        ? 'la versión publicada'
        : 'ningún perfil';
  return (
    <details open className="rounded-lg border border-border-subtle bg-surface p-3">
      <summary className="cursor-pointer text-sm font-semibold text-text-main">Ver cómo se armó</summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-text-muted">
          Capas en el orden en que llegan al modelo · {n(report.totalTokens)} tokens en total · perfil: {source} ·
          núcleo v{report.nucleoVersion}
        </p>
        <ol className="divide-y divide-border-subtle text-sm" aria-label="Capas del prompt">
          {report.layers.map((layer) => (
            <li key={layer.layer} className="flex items-center gap-3 py-1.5">
              <span className="flex-1 text-text-main">{layer.label}</span>
              {layer.cacheable ? (
                <span className="rounded-full bg-status-info/10 px-2 py-0.5 text-xs text-status-info">Caché</span>
              ) : null}
              <span className="font-mono tabular-nums text-text-main">{n(layer.tokensEstimate)}</span>
            </li>
          ))}
          <li className="flex items-center gap-3 py-1.5 font-semibold text-text-main">
            <span className="flex-1">Total</span>
            <span className="font-mono tabular-nums">{n(report.totalTokens)}</span>
          </li>
        </ol>
        <p className="text-xs text-text-muted">
          Núcleo + perfil quedan en caché: {n(report.stableTokens)} de {n(report.totalTokens)} tokens se pagan a
          una fracción en cada pregunta. Si publicás un perfil nuevo, la primera pregunta lo vuelve a cargar a
          precio completo.
        </p>
        <div>
          <h4 className="text-xs font-semibold text-text-main">Herramientas que ve el modelo en esta prueba</h4>
          {report.tools.length === 0 ? (
            <p className="text-xs text-text-muted">Ninguna.</p>
          ) : (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {report.tools.map((tool) => (
                <li key={tool} className="rounded-full bg-surface-alt px-2 py-0.5 font-mono text-xs text-text-main">
                  {tool}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-xs text-text-muted">
            Salen de los permisos de la persona elegida, no de las instrucciones.
          </p>
        </div>
      </div>
    </details>
  );
}

/**
 * "Probar el borrador" (artboard 06): asks VantiOS a question with the DRAFT profile, answering
 * as a permission set, and shows the streamed answer with the chat's own `MessageRow`.
 */
export function PlaygroundPanel({
  draftLabel,
  prepare,
}: {
  /** "borrador v8" / "la versión publicada": what the test will use. */
  draftLabel: string;
  /** Saves any pending edit first, so the test runs on what is on screen. */
  prepare: () => Promise<boolean>;
}) {
  const sets = useQuery({
    queryKey: PERMISSION_SETS_KEY,
    queryFn: vantiosAdmin.listPermissionSets,
    retry: false,
  });
  const [question, setQuestion] = useState('');
  const [asSet, setAsSet] = useState('');
  const [app, setApp] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [answer, setAnswer] = useState<ChatMessage | null>(null);
  const [report, setReport] = useState<VantiosPromptReportDto | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const options = sets.data ?? [];
  const selected = asSet || options[0]?.key || '';
  const canRun = question.trim().length > 0 && selected !== '' && !running;

  const run = async () => {
    if (!canRun) return;
    const text = question.trim();
    setRunning(true);
    setFailure(null);
    setReport(null);
    setAsked(text);
    setAnswer(emptyAnswer());
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      if (!(await prepare())) {
        setAnswer(null);
        setFailure('No se pudo guardar el borrador, así que no se hizo la prueba.');
        return;
      }
      await runPlayground(
        { text, asPermissionSet: selected, ...(app ? { app } : {}) },
        {
          signal: controller.signal,
          onReport: setReport,
          onEvent: (event) => setAnswer((m) => (m ? applyPlaygroundEvent(m, event) : m)),
        },
      );
    } catch (err) {
      if (controller.signal.aborted) {
        setAnswer((m) => (m ? { ...m, streaming: false, stopped: true } : m));
      } else {
        setAnswer(null);
        setFailure(err instanceof Error ? err.message : 'No se pudo hacer la prueba.');
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setRunning(false);
    }
  };

  return (
    <Section
      id="probar"
      title="Probar el borrador"
      description="Hacele una pregunta a VantiOS con el borrador, sin cambiar nada para tu equipo. Así se ve la respuesta en el chat."
      aside={
        <span className="rounded-full bg-status-warning/10 px-2.5 py-1 text-xs font-semibold text-status-warning">
          Usando {draftLabel}
        </span>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="space-y-3">
          <Field id="pg-question" label="Pregunta de prueba">
            {(aria) => (
              <textarea
                {...aria}
                rows={3}
                className={inputClass}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
            )}
          </Field>
          <Field
            id="pg-as"
            label="Responder como"
            hint="Probá con distintos conjuntos de permisos para comprobar qué puede ver cada rol."
            error={sets.isError ? 'No se pudieron cargar los conjuntos de permisos.' : undefined}
          >
            {(aria) => (
              <select {...aria} className={inputClass} value={selected} onChange={(e) => setAsSet(e.target.value)}>
                {options.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field id="pg-app" label="App">
            {(aria) => (
              <select {...aria} className={inputClass} value={app} onChange={(e) => setApp(e.target.value)}>
                {APP_CHOICES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="flex gap-2">
            <button type="button" className={btnPrimary} disabled={!canRun} onClick={() => void run()}>
              {running ? 'Probando…' : 'Probar borrador'}
            </button>
            {running ? (
              <button type="button" className={btn} onClick={() => controllerRef.current?.abort()}>
                Detener
              </button>
            ) : null}
          </div>
        </div>
        <div className="space-y-3">
          <div
            aria-label="Respuesta de ejemplo de VantiOS"
            className="vantios-log min-h-40 rounded-lg border border-border-subtle bg-surface-alt p-3"
          >
            {asked && answer ? (
              <>
                <MessageRow
                  message={{ ...emptyAnswer(), id: 'playground-question', role: 'user', content: asked, streaming: false }}
                  username="Vos"
                  showSteps
                  onResume={noop}
                  onDecide={noop}
                />
                <MessageRow message={answer} username="Vos" showSteps showToolIds onResume={noop} onDecide={noop} />
              </>
            ) : (
              <p className="text-sm text-text-muted">Escribí una pregunta y probá el borrador para ver la respuesta.</p>
            )}
          </div>
          {failure ? (
            <p role="alert" className="text-sm font-medium text-status-danger">
              {failure}
            </p>
          ) : null}
          {report ? <PromptReport report={report} /> : null}
        </div>
      </div>
    </Section>
  );
}
