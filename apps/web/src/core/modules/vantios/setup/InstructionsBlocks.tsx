'use client';

import React from 'react';
import type { VantiosProfileContentDto, VantiosTone } from '@vantegrate/api-types';
import { SetupRadio, setupPanelId, setupTabId } from '@/core/setup/components/ui';
import { APP_LABELS } from './lineDiff';
import { TONE_INSTRUCTIONS } from './PromptAssemblyPanel';
import { Segmented } from './tabs';
import { Field, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
export const tone = (value: string) => value as VantiosTone;

export const MAX_TEXT = 2000;
export const MAX_ADDENDUM = 600;
const TONES: { value: VantiosTone; label: string; hint: string }[] = [
  { value: tone('cercano'), label: 'Cercano', hint: 'Voseo, frases cortas, un toque de calidez. «Dale, lo reviso».' },
  { value: tone('formal'), label: 'Formal', hint: 'Trato de usted, sin coloquialismos. «Procedo a verificarlo».' },
  { value: tone('directo'), label: 'Directo', hint: 'Solo el dato y el siguiente paso, sin vueltas.' },
];

function Counter({ id, value, max }: { id: string; value: string; max: number }) {
  const over = value.length > max;
  return (
    <p
      id={id}
      className={`text-right text-xs tabular-nums ${over ? 'font-semibold text-status-danger' : value.length >= max * 0.9 ? 'text-status-warning' : 'text-text-muted'}`}
    >
      {value.length} / {max}
      {over ? ` · te pasás por ${value.length - max}` : ''}
    </p>
  );
}

interface BlockProps {
  content: VantiosProfileContentDto;
  errors: Record<string, string>;
  edit: (patch: Partial<VantiosProfileContentDto>, pointer: string) => void;
}

export function BusinessBlock({ content, errors, edit }: BlockProps) {
  return (
    <div role="tabpanel" id={setupPanelId('ed', 'negocio')} aria-labelledby={setupTabId('ed', 'negocio')} className="space-y-4 p-4 sm:p-5">
                <Field
                  id="f-about"
                  label="Quiénes somos"
                  hint="Rubro, a qué se dedica la empresa y cómo trabaja. VantiOS lo lee antes de cada respuesta."
                  error={errors['/about']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={8}
                        className={inputClass}
                        value={content.about}
                        onChange={(e) => edit({ about: e.target.value }, '/about')}
                      />
                      <Counter id="f-about-count" value={content.about} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
                <Field
                  id="f-glossary"
                  label="Palabras propias"
                  hint="Siglas y palabras que usa tu equipo y VantiOS podría no entender. Una por línea: palabra = qué significa. Por ejemplo: OC = orden de compra"
                  error={errors['/glossary']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={6}
                        className={`${inputClass} font-mono`}
                        value={content.glossary}
                        onChange={(e) => edit({ glossary: e.target.value }, '/glossary')}
                      />
                      <Counter id="f-glossary-count" value={content.glossary} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
              </div>
  );
}

export function RulesBlock({
  content,
  errors,
  edit,
  scope: activeScope,
  scopeOptions,
  onScope: setScope,
}: BlockProps & {
  scope: string;
  scopeOptions: { id: string; label: string }[];
  onScope: (scope: string) => void;
}) {
  const addendum = (slug: string) => content.appAddenda[slug] ?? '';
  return (
    <div role="tabpanel" id={setupPanelId('ed', 'reglas')} aria-labelledby={setupTabId('ed', 'reglas')} className="space-y-4 p-4 sm:p-5">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-text-main">Para qué se aplican</p>
                  <Segmented
                    label="Alcance de las reglas"
                    options={scopeOptions}
                    value={activeScope}
                    onChange={setScope}
                  />
                </div>
                {activeScope === 'generales' ? (
                  <Field
                    id="f-rules"
                    label="Reglas generales"
                    hint="Una por línea. Valen en todas las apps. Sirven para explicar y contextualizar; no otorgan permisos."
                    error={errors['/businessRules']}
                  >
                    {(aria) => (
                      <>
                        <textarea
                          {...aria}
                          rows={8}
                          className={inputClass}
                          value={content.businessRules}
                          onChange={(e) => edit({ businessRules: e.target.value }, '/businessRules')}
                        />
                        <Counter id="f-rules-count" value={content.businessRules} max={MAX_TEXT} />
                      </>
                    )}
                  </Field>
                ) : (
                  <Field
                    key={activeScope}
                    id={`f-addendum-${activeScope}`}
                    label={`Reglas solo para ${APP_LABELS[activeScope] ?? activeScope}`}
                    hint={`Se suman a la base de ${APP_LABELS[activeScope] ?? activeScope} solo cuando la persona pregunta desde esa app. Hasta ${MAX_ADDENDUM} caracteres.`}
                    error={errors[`/appAddenda/${activeScope}`]}
                  >
                    {(aria) => (
                      <>
                        <textarea
                          {...aria}
                          rows={5}
                          className={inputClass}
                          value={addendum(activeScope)}
                          onChange={(e) =>
                            edit(
                              { appAddenda: { ...content.appAddenda, [activeScope]: e.target.value } },
                              `/appAddenda/${activeScope}`,
                            )
                          }
                        />
                        <Counter id={`f-addendum-${activeScope}-count`} value={addendum(activeScope)} max={MAX_ADDENDUM} />
                      </>
                    )}
                  </Field>
                )}
              </div>
  );
}

export function ToneBlock({ content, errors, edit }: BlockProps) {
  return (
    <div role="tabpanel" id={setupPanelId('ed', 'tono')} aria-labelledby={setupTabId('ed', 'tono')} className="space-y-4 p-4 sm:p-5">
                <div role="radiogroup" aria-labelledby="h-tone">
                  <p id="h-tone" className="text-sm font-semibold text-text-main">
                    Tono de las respuestas
                  </p>
                  <p className="text-sm text-text-muted">El voseo ya viene en el núcleo.</p>
                  {TONES.map((t) => (
                    <SetupRadio
                      key={t.value}
                      name="tone"
                      value={t.value}
                      checked={content.tone === t.value}
                      onChange={() => edit({ tone: t.value }, '/tone')}
                      label={t.label}
                      hint={t.hint}
                    />
                  ))}
                </div>
                <div
                  aria-live="polite"
                  className="rounded-lg border border-status-info/40 bg-status-info/10 p-3 text-xs text-status-info"
                >
                  <b className="mb-1 block font-semibold">Instrucción real que recibe el modelo</b>
                  <span className="block max-w-[56ch]">{TONE_INSTRUCTIONS[content.tone] ?? content.tone}</span>
                </div>
                <Field
                  id="f-tone-note"
                  label="Nota de tono (opcional)"
                  hint="Si querés, aclarale algo puntual."
                  error={errors['/toneNote']}
                >
                  {(aria) => (
                    <>
                      <textarea
                        {...aria}
                        rows={3}
                        className={inputClass}
                        value={content.toneNote}
                        onChange={(e) => edit({ toneNote: e.target.value }, '/toneNote')}
                      />
                      <Counter id="f-tone-note-count" value={content.toneNote} max={MAX_TEXT} />
                    </>
                  )}
                </Field>
              </div>
  );
}
