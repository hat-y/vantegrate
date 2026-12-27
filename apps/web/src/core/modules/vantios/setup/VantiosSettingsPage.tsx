'use client';

import React from 'react';
import Link from 'next/link';
import type { VantiosSettingsDto, VantiosSuggestedQuestion } from '@vantegrate/api-types';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { SetupColumns, SetupSection } from '@/core/setup/components/ui';
import { VantiosLogo } from '../VantiosLogo';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import { EditorForm, SettingsPageFrame, useSettingsEditor } from './settingsEditor';
import { Field, Section, SwitchRow, btn, inputClass } from './ui';

const APPS = [
  { slug: 'arconte', label: 'Arconte' },
  { slug: 'sellium', label: 'Sellium' },
] as const;
const MAX_QUESTIONS_PER_APP = 4;
const RETENTION_DAYS = [30, 90, 180, 365];

function GeneralForm({ initial }: { initial: VantiosSettingsDto }) {
  const { showConfirm, dialog } = useConfirm();
  const editor = useSettingsEditor(initial);
  const { draft, errors, update } = editor;

  const setQuestions = (questions: VantiosSuggestedQuestion[]) => update({ suggestedQuestions: questions });
  const questionsOf = (slug: string) =>
    draft.suggestedQuestions.map((q, index) => ({ q, index })).filter(({ q }) => q.appSlug === slug);

  const toggleEnabled = async (next: boolean) => {
    if (!next) {
      const ok = await showConfirm({
        title: '¿Desactivar VantiOS?',
        description:
          'Las personas de tu equipo van a perder el chat: el botón flotante desaparece de todas las apps. El cambio se aplica al guardar.',
        message: (
          <>
            <p>
              Las personas de tu equipo van a perder el chat: el botón flotante desaparece de todas las apps y
              las conversaciones abiertas se cierran. El historial se conserva según la retención configurada.
            </p>
            <p className="mt-2">Podés volver a activarlo cuando quieras. El cambio se aplica al guardar.</p>
          </>
        ),
        confirmLabel: 'Desactivar VantiOS',
        destructive: true,
      });
      if (!ok) return;
    }
    update({ enabled: next });
  };

  const retentionOptions = RETENTION_DAYS.includes(draft.retentionDays)
    ? RETENTION_DAYS
    : [draft.retentionDays, ...RETENTION_DAYS];

  return (
    <EditorForm editor={editor}>
      <SetupColumns aside={<Preview name={draft.displayName} questions={draft.suggestedQuestions} />}>
      <div className="space-y-6 [&_p]:max-w-[56ch]">
      {!draft.enabled ? (
        <p
          role="status"
          className="rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning"
        >
          VantiOS está desactivado. Nadie de tu equipo ve el chat hasta que lo vuelvas a activar.
        </p>
      ) : null}

      <Section id="general" title="Estado" description="Apagado, nadie lo ve.">
        <SwitchRow
          id="enabled"
          label="VantiOS encendido"
          hint="Muestra el botón flotante y el panel de chat en todas las apps."
          checked={draft.enabled}
          onChange={(next) => void toggleEnabled(next)}
        />
      </Section>

 {VANTIOS_USER_CAP_UI_ENABLED ? (
        <Section id="tope-persona" title="Tope por persona">
          <Field
            id="userCap"
            label="Tope por persona (opcional)"
            hint="En US$ por mes. Al llegar, se frena solo esa persona. Vacío: sin tope por persona."
            error={errors['/userMonthlyCapCents']}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                placeholder="Sin tope"
                className={`${inputClass} max-w-48 tabular-nums`}
                value={editor.capInput}
                onChange={(e) => editor.onCapChange(e.target.value)}
                onBlur={editor.onCapBlur}
              />
            )}
          </Field>
        </Section>
      ) : null}

      <Section id="presentacion" title="Presentación" description="Cómo saluda a tu equipo.">
        <Field
          id="displayName"
          label="Nombre del asistente"
          hint="Es el nombre que aparece en el encabezado del panel."
          error={errors['/displayName']}
        >
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={60}
              className={inputClass}
              value={draft.displayName}
              onChange={(e) => update({ displayName: e.target.value })}
            />
          )}
        </Field>
        <p className="text-sm text-text-muted">
          El contexto del negocio (quiénes son, glosario, reglas y tono) se edita en{' '}
          <Link href="/setup/administracion/vantios-instrucciones" className="font-semibold text-primary underline">
            Instrucciones
          </Link>
          .
        </p>
        <h3 className="text-sm font-semibold text-text-main">Preguntas sugeridas</h3>
        <p className="-mt-2 text-sm text-text-muted">
          Aparecen como atajos cuando se abre un chat vacío, según la app donde esté la persona. Hasta{' '}
          {MAX_QUESTIONS_PER_APP} por app.
        </p>
        <div className="grid gap-6 xl:grid-cols-2">
          {APPS.map((app) => {
            const items = questionsOf(app.slug);
            return (
              <div key={app.slug} className="min-w-0 space-y-2">
                <h4 className="text-sm font-semibold text-text-main">{app.label}</h4>
                <ul className="space-y-2" aria-label={`Preguntas sugeridas de ${app.label}`}>
                  {items.map(({ q, index }, position) => {
                    const id = `sq-${index}`;
                    const error =
                      errors[`/suggestedQuestions/${index}/text`] ?? errors[`/suggestedQuestions/${index}`];
                    return (
                      <li key={index} className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <label htmlFor={id} className="sr-only">
                            Pregunta sugerida {position + 1} de {app.label}
                          </label>
                          <input
                            id={id}
                            type="text"
                            maxLength={120}
                            className={inputClass}
                            aria-invalid={Boolean(error)}
                            aria-describedby={error ? `${id}-error` : undefined}
                            value={q.text}
                            onChange={(e) =>
                              setQuestions(
                                draft.suggestedQuestions.map((x, i) =>
                                  i === index ? { ...x, text: e.target.value } : x,
                                ),
                              )
                            }
                          />
                          {error ? (
                            <p id={`${id}-error`} role="alert" className="mt-1 text-sm font-medium text-status-danger">
                              {error}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className={btn}
                          aria-label={`Quitar pregunta ${position + 1} de ${app.label}`}
                          onClick={() => setQuestions(draft.suggestedQuestions.filter((_, i) => i !== index))}
                        >
                          Quitar
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="button"
                  className={btn}
                  disabled={items.length >= MAX_QUESTIONS_PER_APP}
                  aria-label={`Agregar pregunta de ${app.label}`}
                  onClick={() => setQuestions([...draft.suggestedQuestions, { appSlug: app.slug, text: '' }])}
                >
                  Agregar pregunta
                </button>
              </div>
            );
          })}
        </div>
      </Section>

      <Section
        id="privacidad"
        title="Privacidad"
        description="Qué se guarda y quién lo borra."
      >
        <Field
          id="retentionDays"
          label="Guardar conversaciones"
          hint="Pasado ese plazo, se borran automáticamente."
          error={errors['/retentionDays']}
        >
          {(aria) => (
            <select
              {...aria}
              className={`${inputClass} max-w-48`}
              value={draft.retentionDays}
              onChange={(e) => update({ retentionDays: Number(e.target.value) })}
            >
              {retentionOptions.map((d) => (
                <option key={d} value={d}>
                  {d} días
                </option>
              ))}
            </select>
          )}
        </Field>
        <SwitchRow
          id="allowAttachments"
          label="Permitir adjuntos"
          hint="Imágenes, PDF, Word, Excel (.xlsx), CSV y texto (.txt, .md). Cada persona necesita además el permiso «Adjuntar archivos». Se guardan con la conversación y se borran con ella."
          checked={draft.allowAttachments}
          onChange={(v) => update({ allowAttachments: v })}
        />
        {draft.allowAttachments ? (
          <Field id="maxAttachmentMb" label="Tamaño máximo de un adjunto (MB)" error={errors['/maxAttachmentMb']}>
            {(aria) => (
              <input
                {...aria}
                type="number"
                min={1}
                max={100}
                className={`${inputClass} max-w-32`}
                value={draft.maxAttachmentMb}
                onChange={(e) => update({ maxAttachmentMb: Number.parseInt(e.target.value, 10) || 0 })}
              />
            )}
          </Field>
        ) : null}
        <SwitchRow
          id="allowVoice"
          label="Permitir notas de voz"
          hint="Se transcriben una sola vez y el audio se descarta."
          checked={draft.allowVoice}
          onChange={(v) => update({ allowVoice: v })}
        />
        {draft.allowVoice ? (
          <Field
            id="maxVoiceSeconds"
            label="Duración máxima de una nota de voz (segundos)"
            error={errors['/maxVoiceSeconds']}
          >
            {(aria) => (
              <input
                {...aria}
                type="number"
                min={1}
                max={600}
                className={`${inputClass} max-w-32`}
                value={draft.maxVoiceSeconds}
                onChange={(e) => update({ maxVoiceSeconds: Number.parseInt(e.target.value, 10) || 0 })}
              />
            )}
          </Field>
        ) : null}
        <SwitchRow
          id="allowUserHistoryDelete"
          label="Cada uno puede borrar su historial"
          hint="Desde el panel de VantiOS, en «Historial»."
          checked={draft.allowUserHistoryDelete}
          onChange={(v) => update({ allowUserHistoryDelete: v })}
        />
        <SwitchRow
          id="redactPii"
          label="Ocultar datos personales antes de enviarlos al modelo"
          hint="CUIT y CUIL, correos electrónicos y teléfonos se reemplazan por marcadores y se restituyen al mostrar la respuesta."
          checked={draft.redactPii}
          onChange={(v) => update({ redactPii: v })}
        />
        <p className="text-sm text-text-muted">
          Las acciones aprobadas desde VantiOS quedan siempre en la auditoría y no se borran con el historial.
        </p>
      </Section>

      <Section id="conocimiento" title="Conocimiento" description="Documentos que VantiOS consulta para responder.">
        <p
          role="status"
          className="rounded-lg border border-dashed border-border-subtle bg-surface-alt p-4 text-sm text-text-muted"
        >
          <b className="text-text-main">Disponible en la próxima fase.</b> Por ahora VantiOS responde solo con lo
          que ve en las apps.
        </p>
        <button type="button" className={btn} disabled>
          Subir documento
        </button>
      </Section>

      </div>
      </SetupColumns>
      {dialog}
    </EditorForm>
  );
}

/** The empty chat of the panel, with the draft's name and suggested questions. */
function Preview({ name, questions }: { name: string; questions: VantiosSuggestedQuestion[] }) {
  return (
    <SetupSection id="preview" title="Así lo ve tu equipo">
      <div className="space-y-3 rounded-lg bg-surface-alt p-4 text-sm">
        <p className="flex items-center gap-2 font-semibold text-text-main">
          <VantiosLogo size={24} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
        </p>
        <p className="w-fit rounded-lg border border-border-subtle bg-surface px-3 py-2 text-text-main">
          Hola. ¿En qué te ayudo?
        </p>
        <ul className="flex flex-col items-start gap-2">
          {questions
            .filter((q) => q.text.trim())
            .map((q, index) => (
              <li
                key={index}
                className="rounded-2xl border border-border-subtle bg-surface px-3 py-1 text-primary [overflow-wrap:anywhere]"
              >
                {q.text}
              </li>
            ))}
        </ul>
      </div>
    </SetupSection>
  );
}

/**
 * Setup → VantiOS → General (S20): the on/off switch, how the assistant presents itself, its
 * suggested questions, privacy and retention, and Conocimiento as "próximamente". Models, usage
 * and budget have their own pages; who can use VantiOS and its actions is assigned only in
 * Permission sets (S19). Needs `setup:manage`; the BFF and the backend refuse otherwise.
 */
export function VantiosSettingsPage() {
  return (
    <SettingsPageFrame
      title="VantiOS en general"
      description="Cómo se presenta y qué guarda."
    >
      {(settings) => <GeneralForm initial={settings} />}
    </SettingsPageFrame>
  );
}
