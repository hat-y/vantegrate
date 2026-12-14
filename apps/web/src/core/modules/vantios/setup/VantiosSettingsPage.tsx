'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  VantiosLimitAction,
  PermissionSet,
  VantiosActionDto,
  VantiosModelCatalogDto,
  VantiosSettingsDto,
  VantiosSuggestedQuestion,
  VantiosUsageDto,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import {
  ACTIONS_KEY,
  AdminApiError,
  MODELS_KEY,
  PERMISSION_SETS_KEY,
  SETTINGS_KEY,
  USAGE_KEY,
  vantiosAdmin,
} from './adminClient';
import { formatCents, formatUsd, parseCents } from './money';
import { ModelPicker, type CatalogState } from './ModelPicker';
import { Field, Section, SwitchRow, btn, btnPrimary, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
const DEGRADE = 'degrade' as VantiosLimitAction;
const PAUSE = 'pause' as VantiosLimitAction;

const APPS = [
  { slug: 'arconte', label: 'Arconte' },
  { slug: 'sellium', label: 'Sellium' },
] as const;
const MAX_QUESTIONS_PER_APP = 4;
const RETENTION_DAYS = [30, 90, 180, 365];
const SOURCE_LABELS: Record<string, string> = {
  chat_web: 'Chat web',
  desktop: 'Desktop',
  mobile: 'Mobile',
  playground: 'Prueba de borrador',
  ocr: 'OCR de adjuntos',
  voice: 'Voz',
};
const GRANTS = [
  { grant: 'tool.vantios:execute', label: 'Usar VantiOS', what: 'Abrir el panel y chatear' },
  { grant: 'tool.vantios-attachments:execute', label: 'Adjuntar archivos', what: 'Subir PDF e imágenes al chat' },
  { grant: 'tool.vantios-voice:execute', label: 'Notas de voz', what: 'Dictar mensajes con el micrófono' },
  { grant: 'tool.vantios-usage:execute', label: 'Ver consumo', what: 'Ver cuánto gasta el equipo en esta pantalla' },
] as const;

// Display order and name of the apps of the write actions (the key prefix of each action).
const ACTION_APPS: Record<string, string> = {
  arconte: 'Arconte',
  console: 'Consola',
  records: 'Registros',
  orders: 'Pedidos de Sellium',
};

const BUDGET_ERROR = 'Ingresá un monto válido, por ejemplo 150,00.';
const BUDGET_POINTER = '/monthlyBudgetCents';
const CAP_ERROR = 'Ingresá un monto válido, por ejemplo 25,00, o dejalo vacío para no poner tope.';
const CAP_POINTER = '/userMonthlyCapCents';
/** The API stores the cap as a 32-bit number of cents. */
const MAX_CAP_CENTS = 2_147_483_647;
const SECTIONS = [
  ['general', 'General'],
  ['modelos', 'Modelos y consumo'],
  ['herramientas', 'Herramientas y permisos'],
  ['conocimiento', 'Conocimiento'],
  ['privacidad', 'Privacidad y retención'],
] as const;

const same = (a: VantiosSettingsDto, b: VantiosSettingsDto) => JSON.stringify(a) === JSON.stringify(b);
/** The server sends `null` for "no cap per person"; the form keeps it absent so null and absent are the same value. */
const normalize = (s: VantiosSettingsDto): VantiosSettingsDto => ({
  ...s,
  userMonthlyCapCents: s.userMonthlyCapCents ?? undefined,
});
/** `""` is no cap; an amount is whole cents; anything else is `'invalid'`. */
function parseCap(text: string): number | undefined | 'invalid' {
  if (text.trim() === '') return undefined;
  const cents = parseCents(text);
  return cents === null || cents > MAX_CAP_CENTS ? 'invalid' : cents;
}
const capText = (cents: number | undefined) => (cents === undefined ? '' : formatCents(cents));
const pointerOf = (field: string) => `/${field}`;

function UsageMeter({ usage, onLimit }: { usage: VantiosUsageDto; onLimit: VantiosLimitAction }) {
  const percent = Math.min(100, usage.percent);
  const state = usage.percent >= 100 ? 'bad' : usage.overWarning ? 'warn' : 'ok';
  const after =
    onLimit === PAUSE
      ? 'VantiOS se pausa hasta el próximo mes.'
      : 'VantiOS va a responder con el modelo ligero.';
  return (
    <div aria-live="polite" className="space-y-4">
      {usage.overWarning ? (
        <p
          role="status"
          className={`rounded-lg border p-3 text-sm ${
            state === 'bad'
              ? 'border-status-danger/40 bg-status-danger/10 text-status-danger'
              : 'border-status-warning/40 bg-status-warning/10 text-status-warning'
          }`}
        >
          Tu equipo usó el {usage.percent} % del tope mensual ({formatUsd(usage.monthToDateCents)} de{' '}
          {formatUsd(usage.budgetCents)}). Al llegar al 100 %, {after}
        </p>
      ) : null}
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <b className="text-sm text-text-main">
            {formatUsd(usage.monthToDateCents)} de {formatUsd(usage.budgetCents)}
          </b>
          <span className="text-xs text-text-muted">{usage.percent} % del tope este mes</span>
        </div>
        <div
          role="progressbar"
          aria-label="Consumo del mes"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-surface-alt"
        >
          <i
            className={`block h-full origin-left rounded-full motion-safe:transition-transform ${
              state === 'bad' ? 'bg-status-danger' : state === 'warn' ? 'bg-status-warning' : 'bg-primary'
            }`}
            style={{ transform: `scaleX(${percent / 100})` }}
          />
        </div>
        <p className="mt-1 text-xs text-text-muted">Aviso al {usage.warnAtPercent} %</p>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h4 className="text-sm font-semibold text-text-main">Por persona</h4>
          {usage.users.length === 0 ? (
            <p className="mt-2 text-xs text-text-muted">Todavía no hay consumo este mes.</p>
          ) : (
            <table className="mt-2 w-full text-left text-sm">
              <caption className="sr-only">Consumo del mes por persona</caption>
              <thead className="text-xs text-text-muted">
                <tr>
                  <th scope="col" className="py-1 pr-2 font-medium">
                    Persona
                  </th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">
                    Tokens
                  </th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">
                    Consumo
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Tope
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {usage.users.map((u) => (
                  <tr key={u.userId}>
                    <th scope="row" className="py-1.5 pr-2 font-normal text-text-main">
                      {u.name}
                    </th>
                    <td className="py-1.5 pr-2 text-right text-xs text-text-muted tabular-nums">
                      {u.tokens.toLocaleString('es-AR')}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-text-main">
                      {formatUsd(u.costCents)}
                    </td>
                    <td className="py-1.5 text-xs">
                      {u.capCents == null ? (
                        <span className="text-text-muted">Sin tope</span>
                      ) : u.capReached ? (
                        <span className="font-semibold text-status-danger">
                          Tope alcanzado ({formatUsd(u.capCents)})
                        </span>
                      ) : (
                        <span className="text-text-muted">
                          {u.capPercent ?? 0} % de {formatUsd(u.capCents)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-xs text-text-muted">
            {usage.userCapCents == null
              ? 'No hay tope por persona: cada una puede usar hasta el tope del equipo.'
              : `Tope por persona: ${formatUsd(usage.userCapCents)} al mes.`}
          </p>
        </div>
        <div>
          <h4 className="text-sm font-semibold text-text-main">Por origen</h4>
          <ul className="mt-2 divide-y divide-border-subtle text-sm">
            {usage.bySource.map((s) => (
              <li key={s.source} className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-text-main">{SOURCE_LABELS[s.source] ?? s.source}</span>
                <span className="font-mono tabular-nums text-text-main">{formatUsd(s.costCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function SettingsForm({ initial }: { initial: VantiosSettingsDto }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [saved, setSaved] = useState(() => normalize(initial));
  const [draft, setDraft] = useState(() => normalize(initial));
  const [budgetText, setBudgetText] = useState(formatCents(initial.monthlyBudgetCents));
  const [capInput, setCapInput] = useState(() => capText(normalize(initial).userMonthlyCapCents));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const models = useQuery({ queryKey: MODELS_KEY, queryFn: vantiosAdmin.getModels, retry: false });
  const catalogState: CatalogState = models.isPending
    ? { status: 'pending' }
    : models.isError
      ? { status: 'error', retry: () => void models.refetch() }
      : { status: 'ready', catalog: models.data satisfies VantiosModelCatalogDto };
  const usage = useQuery({ queryKey: USAGE_KEY, queryFn: vantiosAdmin.getUsage, retry: false });
  const actions = useQuery({ queryKey: ACTIONS_KEY, queryFn: vantiosAdmin.getActions, retry: false });
  const sets = useQuery({
    queryKey: PERMISSION_SETS_KEY,
    queryFn: vantiosAdmin.listPermissionSets,
    retry: false,
  });

  const budgetCents = parseCents(budgetText);
  const capParsed = parseCap(capInput);
  const dirty = !same(draft, saved) || budgetCents === null || capParsed === 'invalid';

  const clearErrors = (matches: (pointer: string) => boolean) =>
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([pointer]) => !matches(pointer))));

  const update = (patch: Partial<VantiosSettingsDto>) => {
    setDraft((d) => ({ ...d, ...patch }));
    const touched = Object.keys(patch).map(pointerOf);
    clearErrors((pointer) => touched.some((t) => pointer === t || pointer.startsWith(`${t}/`)));
  };

  const setQuestions = (questions: VantiosSuggestedQuestion[]) => update({ suggestedQuestions: questions });
  const questionsOf = (slug: string) =>
    draft.suggestedQuestions.map((q, index) => ({ q, index })).filter(({ q }) => q.appSlug === slug);

  const onBudgetChange = (text: string) => {
    setBudgetText(text);
    clearErrors((pointer) => pointer === BUDGET_POINTER);
    const cents = parseCents(text);
    if (cents !== null) setDraft((d) => ({ ...d, monthlyBudgetCents: cents }));
  };
  const onBudgetBlur = () => {
    if (budgetCents === null) setErrors((prev) => ({ ...prev, [BUDGET_POINTER]: BUDGET_ERROR }));
    else setBudgetText(formatCents(budgetCents));
  };

  const onCapChange = (text: string) => {
    setCapInput(text);
    clearErrors((pointer) => pointer === CAP_POINTER);
    const parsed = parseCap(text);
    if (parsed !== 'invalid') setDraft((d) => ({ ...d, userMonthlyCapCents: parsed }));
  };
  const onCapBlur = () => {
    if (capParsed === 'invalid') setErrors((prev) => ({ ...prev, [CAP_POINTER]: CAP_ERROR }));
    else setCapInput(capText(capParsed));
  };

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

  const discard = () => {
    setDraft(saved);
    setBudgetText(formatCents(saved.monthlyBudgetCents));
    setCapInput(capText(saved.userMonthlyCapCents));
    setErrors({});
  };

  const save = async () => {
    if (saving) return;
    if (budgetCents === null) {
      setErrors((prev) => ({ ...prev, [BUDGET_POINTER]: BUDGET_ERROR }));
      document.getElementById('budget')?.focus();
      return;
    }
    if (capParsed === 'invalid') {
      setErrors((prev) => ({ ...prev, [CAP_POINTER]: CAP_ERROR }));
      document.getElementById('userCap')?.focus();
      return;
    }
    setSaving(true);
    setErrors({});
    try {
      const result = normalize(
        await vantiosAdmin.putSettings({ ...draft, monthlyBudgetCents: budgetCents, userMonthlyCapCents: capParsed }),
      );
      setSaved(result);
      setDraft(result);
      setBudgetText(formatCents(result.monthlyBudgetCents));
      setCapInput(capText(result.userMonthlyCapCents));
      queryClient.setQueryData(SETTINGS_KEY, result);
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      toast({ title: 'Configuración de VantiOS guardada', type: 'success' });
    } catch (err) {
      if (err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: 'No se pudo guardar. Tus cambios siguen acá.',
          description: err instanceof Error ? err.message : undefined,
          type: 'error',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const retentionOptions = RETENTION_DAYS.includes(draft.retentionDays)
    ? RETENTION_DAYS
    : [draft.retentionDays, ...RETENTION_DAYS];
  const setsGranting = (grant: string): PermissionSet[] =>
    (sets.data ?? []).filter((s) => s.grants.includes(grant));
  const actionGroups = Object.entries(ACTION_APPS)
    .map(([app, label]) => ({ app, label, items: (actions.data ?? []).filter((a) => a.app === app) }))
    .filter((g) => g.items.length > 0);

  return (
    <form
      noValidate
      autoComplete="off"
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {!draft.enabled ? (
        <p
          role="status"
          className="rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning"
        >
          VantiOS está desactivado. Nadie de tu equipo ve el chat hasta que lo vuelvas a activar.
        </p>
      ) : null}

      <nav aria-label="En esta página" className="flex flex-wrap gap-2 text-sm">
        {SECTIONS.map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className="rounded-lg px-2 py-1 text-text-muted hover:bg-surface-alt hover:text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            {label}
          </a>
        ))}
      </nav>

      <Section
        id="general"
        title="General"
        description="Quién ve VantiOS y cómo se presenta. Los cambios se aplican a todo el tenant."
      >
        <SwitchRow
          id="enabled"
          label="VantiOS habilitado"
          hint="Muestra el botón flotante y el panel de chat en todas las apps."
          checked={draft.enabled}
          onChange={(next) => void toggleEnabled(next)}
        />
        <Field
          id="displayName"
          label="Nombre visible del asistente"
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
            Instrucciones por cliente
          </Link>
          .
        </p>
        <h3 className="font-display text-base font-semibold text-text-main">Preguntas sugeridas</h3>
        <p className="-mt-2 text-xs text-text-muted">
          Aparecen como atajos cuando se abre un chat vacío, según la app donde esté la persona. Hasta{' '}
          {MAX_QUESTIONS_PER_APP} por app.
        </p>
        <div className="grid gap-6 md:grid-cols-2">
          {APPS.map((app) => {
            const items = questionsOf(app.slug);
            return (
              <div key={app.slug} className="space-y-2">
                <h4 className="text-sm font-semibold text-text-main">{app.label}</h4>
                <ul className="space-y-2" aria-label={`Preguntas sugeridas de ${app.label}`}>
                  {items.map(({ q, index }, position) => {
                    const id = `sq-${index}`;
                    const error =
                      errors[`/suggestedQuestions/${index}/text`] ?? errors[`/suggestedQuestions/${index}`];
                    return (
                      <li key={index} className="flex items-start gap-2">
                        <div className="flex-1">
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
                            <p id={`${id}-error`} role="alert" className="mt-1 text-xs font-medium text-status-danger">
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
        id="modelos"
        title="Modelos y consumo"
        description="VantiOS elige el nivel según la complejidad de cada pedido. Los modelos y sus precios vienen del catálogo de OpenRouter (solo los que pueden usar herramientas)."
      >
        {models.data?.source === 'fallback' ? (
          <p
            role="status"
            className="rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning"
          >
            No se pudo consultar el catálogo de OpenRouter: se muestra una lista básica con precios de referencia.
          </p>
        ) : null}
        <div className="grid gap-4 md:grid-cols-3">
          {(
            [
              ['lightModel', 'Ligero', 'Saludos, búsquedas simples y respuestas cortas. También es el que se usa al llegar al tope.'],
              ['standardModel', 'Estándar', 'Consultas con herramientas, resúmenes de documentos y preguntas sobre listados.'],
              ['deepModel', 'Profundo', 'Análisis de varios documentos a la vez, informes y razonamiento paso a paso.'],
            ] as const
          ).map(([field, title, hint]) => (
            <div key={field} className="space-y-1 rounded-lg border border-border-subtle p-3">
              <h3 className="text-sm font-semibold text-text-main">{title}</h3>
              <p className="text-xs text-text-muted">{hint}</p>
              <Field id={field} label={`Modelo ${title.toLowerCase()}`} error={errors[pointerOf(field)]}>
                {(aria) => (
                  <ModelPicker
                    id={aria.id}
                    aria={aria}
                    value={draft[field]}
                    onChange={(v) => update({ [field]: v })}
                    state={catalogState}
                  />
                )}
              </Field>
            </div>
          ))}
        </div>
        <h3 className="font-display text-base font-semibold text-text-main">Tope mensual</h3>
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            id="budget"
            label="Presupuesto mensual (USD)"
            hint="Se guarda en centavos, sin redondeos. Se renueva el día 1 de cada mes a las 00:00, hora de Buenos Aires."
            error={errors[BUDGET_POINTER]}
          >
            {(aria) => (
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="text-sm text-text-muted">
                  US$
                </span>
                <input
                  {...aria}
                  type="text"
                  inputMode="decimal"
                  className={inputClass}
                  value={budgetText}
                  onChange={(e) => onBudgetChange(e.target.value)}
                  onBlur={onBudgetBlur}
                />
              </div>
            )}
          </Field>
          <Field
            id="warnAtPercent"
            label="Avisar al llegar a (%)"
            hint="Se avisa a quienes tienen el permiso «Ver consumo» y se muestra un banner."
            error={errors['/warnAtPercent']}
          >
            {(aria) => (
              <input
                {...aria}
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                step={1}
                className={inputClass}
                value={draft.warnAtPercent}
                onChange={(e) => update({ warnAtPercent: Number.parseInt(e.target.value, 10) || 0 })}
              />
            )}
          </Field>
          <Field
            id="userCap"
            label="Tope mensual por persona (opcional)"
            hint="En USD, se guarda en centavos. Vacío = sin tope por persona. Cada persona tiene el suyo: al llegar, se aplica «Al llegar al tope» solo a esa persona y el resto sigue."
            error={errors[CAP_POINTER]}
          >
            {(aria) => (
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="text-sm text-text-muted">
                  US$
                </span>
                <input
                  {...aria}
                  type="text"
                  inputMode="decimal"
                  placeholder="Sin tope"
                  className={inputClass}
                  value={capInput}
                  onChange={(e) => onCapChange(e.target.value)}
                  onBlur={onCapBlur}
                />
              </div>
            )}
          </Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-text-main">Al llegar al tope</legend>
          <div className="grid gap-3 md:grid-cols-2">
            {(
              [
                [DEGRADE, 'Pasar al modelo ligero', 'Sigue respondiendo, con menos capacidad, hasta fin de mes.'],
                [PAUSE, 'Pausar VantiOS hasta el próximo mes', 'El chat avisa que está en pausa y no gasta más.'],
              ] as const
            ).map(([value, title, hint]) => (
              <label
                key={value}
                className="flex items-start gap-2 rounded-lg border border-border-subtle p-3 text-sm text-text-main"
              >
                <input
                  type="radio"
                  name="onLimit"
                  value={value}
                  checked={draft.onLimit === value}
                  onChange={() => update({ onLimit: value })}
                />
                <span>
                  <b>{title}</b>
                  <span className="block text-xs text-text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <h3 className="font-display text-base font-semibold text-text-main">Consumo de este mes</h3>
        {usage.isPending ? (
          <p className="text-sm text-text-muted">Cargando consumo…</p>
        ) : usage.isError ? (
          <p role="alert" className="text-sm text-status-danger">
            No se pudo cargar el consumo del mes.
          </p>
        ) : (
          <UsageMeter usage={usage.data} onLimit={saved.onLimit} />
        )}
      </Section>

      <Section
        id="herramientas"
        title="Herramientas y permisos"
        description="Qué puede hacer VantiOS por cuenta de cada persona y quién puede usarlo."
        aside={
          <Link href="/setup/administracion/permission-sets" className="text-sm font-semibold text-primary underline">
            Editar en Conjuntos de permisos
          </Link>
        }
      >
        <p className="rounded-lg border border-border-subtle bg-surface-alt p-3 text-sm text-text-main">
          VantiOS nunca tiene más permisos que la persona que lo usa. Las acciones que cambian datos están apagadas
          hasta que las enciendas acá, necesitan además el permiso de la pantalla correspondiente y siempre piden
          confirmación a la persona.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Permisos del chat de VantiOS</caption>
            <thead className="text-xs text-text-muted">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">
                  Permiso
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  Qué permite
                </th>
                <th scope="col" className="py-2 font-medium">
                  Lo otorgan
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {GRANTS.map((item) => (
                <tr key={item.grant}>
                  <td className="py-2 pr-3 align-top">
                    <b className="text-text-main">{item.label}</b>
                    <br />
                    <code className="font-mono text-xs text-text-muted">{item.grant}</code>
                  </td>
                  <td className="py-2 pr-3 align-top text-text-main">{item.what}</td>
                  <td className="py-2 align-top">
                    {sets.isPending ? (
                      <span className="text-xs text-text-muted">Cargando…</span>
                    ) : sets.isError ? (
                      <span className="text-xs text-text-muted">No se pudo cargar.</span>
                    ) : setsGranting(item.grant).length === 0 ? (
                      <span className="text-xs text-text-muted">Ningún conjunto de permisos la tiene todavía</span>
                    ) : (
                      <ul className="flex flex-wrap gap-1.5">
                        {setsGranting(item.grant).map((s) => (
                          <li key={s.key} className="rounded-full bg-surface-alt px-2 py-0.5 text-xs text-text-main">
                            {s.label}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3 className="font-display text-base font-semibold text-text-main">Acciones que pueden cambiar datos</h3>
        <p className="-mt-2 text-xs text-text-muted">
          Cada acción la usa solo quien tiene su permiso propio y además el permiso de la pantalla. Se asignan en
          Conjuntos de permisos; esta tabla es solo informativa.
        </p>
        <Link
          href="/setup/administracion/permission-sets"
          className="inline-block text-sm font-semibold text-primary underline"
        >
          Asignar en Conjuntos de permisos
        </Link>
        {actions.isPending ? (
          <p className="text-sm text-text-muted">Cargando acciones…</p>
        ) : actions.isError ? (
          <p role="alert" className="text-sm text-status-danger">
            No se pudo cargar la lista de acciones.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Acciones de escritura de VantiOS</caption>
              <thead className="text-xs text-text-muted">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Acción
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Efecto
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Quién la puede usar
                  </th>
                </tr>
              </thead>
              {actionGroups.map((group) => (
                <tbody key={group.app} className="divide-y divide-border-subtle border-t border-border-subtle">
                  <tr>
                    <th
                      scope="rowgroup"
                      colSpan={3}
                      className="bg-surface-alt px-2 py-1.5 text-xs font-semibold text-text-main"
                    >
                      {group.label}
                    </th>
                  </tr>
                  {group.items.map((action) => (
                    <tr key={action.key}>
                      <td className="py-2 pr-3 align-top">
                        <b className="text-text-main">{action.label}</b>
                        <br />
                        <code className="font-mono text-xs text-text-muted">{action.grantKey}</code>
                      </td>
                      <td className="py-2 pr-3 align-top text-text-main">
                        <p>{action.description}</p>
                        <p className="mt-1 text-xs text-text-muted">{action.riskNote}</p>
                        <span
                          className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                            action.reversible
                              ? 'bg-surface-alt text-text-muted'
                              : 'bg-status-warning/10 text-status-warning'
                          }`}
                        >
                          {action.reversible ? 'Reversible' : 'Irreversible'}
                        </span>
                      </td>
                      <td className="py-2 align-top">
                        {action.permissionSets.length === 0 ? (
                          <span className="text-xs text-text-muted">Ningún conjunto de permisos la tiene todavía</span>
                        ) : (
                          <ul className="flex flex-wrap gap-1.5" aria-label={`Conjuntos que pueden ${action.label}`}>
                            {action.permissionSets.map((s) => (
                              <li key={s.key} className="rounded-full bg-surface-alt px-2 py-0.5 text-xs text-text-main">
                                {s.label}
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="mt-1 text-xs text-text-muted">
                          Más el permiso de la pantalla:{' '}
                          <code className="font-mono">{action.requiredCapability}</code>
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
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

      <Section
        id="privacidad"
        title="Privacidad y retención"
        description="Qué se guarda de las conversaciones y qué sale hacia el modelo."
      >
        <Field
          id="retentionDays"
          label="Conservar conversaciones"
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
          hint="PDF e imágenes. Se leen con OCR y no se guardan una vez terminada la conversación."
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
          label="Permitir que cada persona borre su propio historial"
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
        <p className="text-xs text-text-muted">
          Las acciones aprobadas desde VantiOS quedan siempre en la auditoría y no se borran con el historial.
        </p>
      </Section>

      {dirty ? (
        <div
          role="region"
          aria-label="Cambios sin guardar"
          // sm:mr-24 keeps Guardar clear of the floating VantiOS button (bottom-right, desktop only).
          className="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-border-subtle bg-surface p-3 shadow-lg sm:mr-24"
        >
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-warning" />
          <p className="flex-1 text-sm font-medium text-text-main">Tenés cambios sin guardar</p>
          <button type="button" className={btn} onClick={discard} disabled={saving}>
            Descartar
          </button>
          <button type="submit" className={btnPrimary} disabled={saving} aria-busy={saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      ) : null}
      {dialog}
    </form>
  );
}

/**
 * Setup → VantiOS (artboard 03, S5). General, models and monthly budget with the month's usage,
 * the 4 chat permissions (read-only here), Conocimiento (next phase) and privacy. Needs
 * `setup:manage`; the BFF and the backend refuse otherwise.
 */
export function VantiosSettingsPage() {
  const query = useQuery({ queryKey: SETTINGS_KEY, queryFn: vantiosAdmin.getSettings, retry: false });
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;

  return (
    <div className="space-y-6">
      <header>
        <SetupBreadcrumbs
          crumbs={[
            { label: 'Configuración', href: '/setup' },
            { label: 'Administración', href: '/setup/administracion' },
            { label: 'VantiOS' },
          ]}
        />
        <h1 className="font-display text-2xl font-bold text-text-main">VantiOS</h1>
        <p className="mt-1 max-w-2xl text-sm text-text-muted">
          El asistente de chat: qué sabe, qué puede hacer y cuánto puede gastar.
        </p>
      </header>
      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando configuración de VantiOS…</p>
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para configurar VantiOS. Pedile acceso de administración a quien gestione tu
          organización.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{query.error.message || 'No se pudo cargar la configuración.'}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <SettingsForm initial={query.data} />
      )}
    </div>
  );
}
