'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VantiosPromptReportDto } from '@vantegrate/api-types';
import type { ChatMessage } from '../chatTypes';
import { MessageRow } from '../MessageRow';
import '../vantios.css';
import { PERMISSION_SETS_KEY, vantiosAdmin } from './adminClient';
import { applyPlaygroundEvent, emptyAnswer, runPlayground } from './playgroundStream';
import { StatusPill } from './tabs';
import { Field, btnPrimary, btn, inputClass } from './ui';

const APP_LABEL: Record<string, string> = { arconte: 'Arconte', sellium: 'Sellium' };
const noop = () => undefined;
export const n = (value: number) => value.toLocaleString('es-AR');

/** The four layers of a prompt, as «Cómo se arma» explains them (ids are those of `PROMPT_REPORT`). */
const LAYER_INFO = [
  {
    layer: 'nucleo',
    label: 'Núcleo VantiOS',
    locked: true,
    text: 'Reglas fijas de VantiOS: seguridad, confirmaciones y formato. Son iguales para todos los clientes y no se editan.',
  },
  {
    layer: 'perfil',
    label: 'Perfil del cliente',
    locked: false,
    text: 'Lo que escribís acá: sobre el negocio, palabras propias, reglas y tono.',
  },
  {
    layer: 'base_app',
    label: 'Base de la app + reglas de la app',
    locked: false,
    text: 'La base de la app donde está la persona, más lo que le sumaste solo a esa app. No entran las demás apps.',
  },
  {
    layer: 'contexto',
    label: 'Contexto',
    locked: false,
    text: 'Quién pregunta, en qué pantalla está, la fecha y la moneda. Cambia en cada pregunta.',
  },
];

const LAYER_BAR = ['bg-text-muted', 'bg-primary', 'bg-secondary', 'bg-status-info'];

/**
 * «Cómo se arma» (artboard 02): the layers of the last test with their tokens, the locked core
 * first. Before any test the layers are explained without numbers (the report only comes with a run).
 */
export function LayersPanel({
  report,
  nucleoVersion,
}: {
  report: VantiosPromptReportDto | null;
  nucleoVersion: string;
}) {
  const source =
    report?.profileSource === 'draft'
      ? 'el borrador'
      : report?.profileSource === 'published'
        ? 'la versión publicada'
        : 'ningún perfil';
  const rows = LAYER_INFO.map((info, i) => {
    const found = report?.layers.find((l) => l.layer === info.layer);
    return {
      ...info,
      index: i,
      tokens: found?.tokensEstimate,
      cacheable: found?.cacheable ?? false,
      name: found?.label ?? info.label,
    };
  });
  return (
    <div className="flex-1 space-y-3 overflow-y-auto p-4">
      {report ? (
        <p className="text-xs text-text-muted">
          Capas en el orden en que llegan al modelo · perfil: {source} · núcleo v{report.nucleoVersion}
        </p>
      ) : (
        <p className="text-xs text-text-muted">
          Núcleo v{nucleoVersion}. Hacé una prueba en «Probar» y acá vas a ver cuántos tokens pesa cada capa.
        </p>
      )}
      {report && report.totalTokens > 0 ? (
        <div role="img" aria-label="Reparto de tokens entre las capas" className="flex h-3.5 gap-0.5 overflow-hidden rounded-md">
          {rows.map((r) =>
            r.tokens ? <i key={r.layer} className={`block min-w-1 ${LAYER_BAR[r.index]}`} style={{ flex: r.tokens }} /> : null,
          )}
        </div>
      ) : null}
      <ol className="space-y-2" aria-label="Capas del prompt">
        {rows.map((r) => (
          <li
            key={r.layer}
            className={`space-y-1 rounded-lg border border-border-subtle p-3 ${r.locked ? 'bg-surface-alt' : 'bg-surface'}`}
          >
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text-main">
              <span className="flex-1">{r.name}</span>
              {r.locked ? <StatusPill tone="neutral">Bloqueado</StatusPill> : null}
              {r.cacheable ? <StatusPill tone="info">Caché</StatusPill> : null}
              {r.tokens !== undefined ? <span className="font-mono tabular-nums">{n(r.tokens)}</span> : null}
            </div>
            <p className="text-xs text-text-muted">{r.text}</p>
          </li>
        ))}
        {report ? (
          <li className="flex items-center gap-3 px-1 text-sm font-semibold text-text-main">
            <span className="flex-1">Total</span>
            <span className="font-mono tabular-nums">{n(report.totalTokens)}</span>
          </li>
        ) : null}
      </ol>
      {report ? (
        <>
          <p className="text-xs text-text-muted">
            Núcleo + perfil quedan en caché: {n(report.stableTokens)} de {n(report.totalTokens)} tokens se pagan a una
            fracción en cada pregunta. Si publicás un perfil nuevo, la primera pregunta lo vuelve a cargar a precio
            completo.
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
            <p className="mt-1 text-xs text-text-muted">Salen de los permisos de la persona elegida, no de las instrucciones.</p>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * «Probar» (artboard 02): asks VantiOS a question with the DRAFT profile, answering as a permission
 * set, and shows the streamed answer with the chat's own `MessageRow`.
 */
export function PlaygroundPanel({
  draftLabel,
  prepare,
  licensedApps,
  onReport,
}: {
  /** "borrador v8" / "la versión publicada": what the test will use. */
  draftLabel: string;
  /** Saves any pending edit first, so the test runs on what is on screen. */
  prepare: () => Promise<boolean>;
  /** Apps the tenant is licensed for: the only ones the test can be run in. */
  licensedApps: readonly string[];
  /** Called with the layers of each test (and the app chosen), for the common block and «Cómo se arma». */
  onReport: (report: VantiosPromptReportDto, app: string) => void;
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
  const [failure, setFailure] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const choices = sets.data ?? [];
  const selected = asSet || choices[0]?.key || '';
  const canRun = question.trim().length > 0 && selected !== '' && !running;

  const run = async () => {
    if (!canRun) return;
    const text = question.trim();
    setRunning(true);
    setFailure(null);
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
          onReport: (report) => onReport(report, app),
          onEvent: (event) => setAnswer((m) => (m ? applyPlaygroundEvent(m, event) : m)),
        },
      );
    } catch (err) {
      if (controller.signal.aborted) {
        setAnswer((m) => (m ? { ...m, streaming: false, stopped: true } : m));
      } else {
        setAnswer(null);
        setFailure(userMessage(err, 'No se pudo hacer la prueba. Intentá de nuevo.'));
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="border-b border-border-subtle px-4 py-2.5 text-xs text-text-muted">
        <b className="text-text-main">Probando {draftLabel}</b>. No guarda conversaciones ni ejecuta acciones.
      </p>
      <div
        role="log"
        aria-label="Respuesta de ejemplo de VantiOS"
        className="vantios-log min-h-48 flex-1 overflow-y-auto bg-background p-3 lg:max-h-[26rem]"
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
        <p role="alert" className="border-t border-border-subtle px-4 py-2 text-sm font-medium text-status-danger">
          {failure}
        </p>
      ) : null}
      <div className="space-y-3 border-t border-border-subtle p-4">
        <Field id="pg-question" label="Pregunta de prueba">
          {(aria) => (
            <textarea
              {...aria}
              rows={2}
              className={inputClass}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            id="pg-as"
            label="Responder como"
            error={sets.isError ? 'No se pudieron cargar los conjuntos de permisos.' : undefined}
          >
            {(aria) => (
              <select {...aria} className={inputClass} value={selected} onChange={(e) => setAsSet(e.target.value)}>
                {choices.map((s) => (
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
                <option value="">La del cliente por defecto</option>
                {licensedApps.map((slug) => (
                  <option key={slug} value={slug}>
                    {APP_LABEL[slug] ?? slug}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <p className="text-xs text-text-muted">
          Probá con distintos conjuntos de permisos para comprobar qué puede ver cada rol.
        </p>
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
    </div>
  );
}
