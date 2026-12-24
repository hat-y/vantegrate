'use client';

import React, { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AiCapAction, AiCapDto } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { WindowActions } from '@/core/setup/components/company/WindowActions';
import { DraftModal, SetupRadio, SetupSection, setupBtn, useUnsavedChangesGuard } from '@/core/setup/components/ui';
import { AdminApiError, SETTINGS_KEY, USAGE_KEY } from './adminClient';
import {
  AI_APP_NAMES,
  AI_USAGE_KEY,
  DEGRADE,
  PAUSE,
  WARN,
  aiUsage,
  alertCents,
  capState,
  capStops,
  type AiApp,
  type AiScope,
} from './aiUsage';
import { formatCents, formatUsd, parseCents } from './money';
import { Field, inputClass } from './ui';
import { MICRO_PER_CENT, microToCents, nextMonthName } from './usageMath';

export const AMOUNT_ERROR = 'Ingresá un monto válido, por ejemplo 150,00.';
/** The API stores a cap as a 32-bit number of cents. */
const MAX_CAP_CENTS = 2_147_483_647;
const DEFAULT_WARN_AT = 80;

export interface CapContext {
  scope: AiScope;
  /** The cap of this scope; absent is no cap. */
  cap?: AiCapDto;
  /** The general cap, which always applies over the one of an application. */
  generalCap?: AiCapDto;
  /** Spent this month against this scope, in micro-USD. */
  spentMicro: number;
  monthStart: string;
  hasVantios: boolean;
  /** The model VantiOS uses past the general cap, by name. */
  lightModelName?: string;
}

const capTitle = (scope: AiScope) => (scope === 'general' ? 'Tope general' : `Tope de ${AI_APP_NAMES[scope]}`);

type Fact = [label: string, value: string, hint?: string];

const PAUSED: Record<AiApp, string> = {
  arconte: 'Frena la lectura automática',
  sellium: 'Frena el asistente',
  vantios: 'VantiOS se pausa',
};

function capFacts({ scope, cap, generalCap, monthStart, hasVantios, lightModelName }: CapContext): Fact[] {
  const renewal = `el 1 de ${nextMonthName(monthStart)}`;
  if (scope !== 'general' && !cap && generalCap) {
    return [
      ['Tope', 'Solo el general', `${formatUsd(generalCap.capCents)} por mes para toda la empresa`],
      ['Aviso', `Al ${generalCap.warnAtPercent}\u00a0% del general`, `Cuando se gasten ${formatUsd(alertCents(generalCap))}`],
      scope === 'vantios'
        ? ['Al llegar al tope', 'Lo que diga el general', 'El general frena o abarata VantiOS']
        : ['Al llegar al tope', `${AI_APP_NAMES[scope]} sigue`, `El tope general no frena a ${AI_APP_NAMES[scope]}`],
    ];
  }
  if (!cap) {
    return [
      [
        'Tope',
        'Sin tope',
        scope === 'general' ? 'No hay un máximo para el mes' : `${AI_APP_NAMES[scope]} no tiene un máximo para el mes`,
      ],
    ];
  }
  const warning: Fact = ['Aviso', `Al ${cap.warnAtPercent}\u00a0%`, `Cuando se gasten ${formatUsd(alertCents(cap))}`];
  const amount: Fact = [
    'Tope',
    formatUsd(cap.capCents),
    scope === 'general' ? `Vuelve a cero ${renewal}` : `Propio de ${AI_APP_NAMES[scope]}. Vuelve a cero ${renewal}`,
  ];
  let atLimit: Fact;
  if (!capStops(scope, cap.onLimit, hasVantios)) {
    atLimit = [
      'Al llegar al tope',
      'Avisa y sigue',
      'No se corta nada',
    ];
  } else if (scope === 'general') {
    atLimit =
      cap.onLimit === PAUSE
        ? ['Al llegar al tope', 'VantiOS se pausa', `Vuelve ${renewal}. ${OTHERS_GO_ON}`]
        : ['Al llegar al tope', 'VantiOS sigue con un modelo más económico', lightModelName ? `${lightModelName}. ${OTHERS_GO_ON}` : OTHERS_GO_ON];
  } else {
    atLimit = ['Al llegar al tope', PAUSED[scope], `Vuelve ${renewal}`];
  }
  return [amount, warning, atLimit];
}

/** The general cap only stops or cheapens VantiOS (T26). */
const OTHERS_GO_ON = 'Las demás aplicaciones siguen';

/** A cap as up to three facts; the fields to change it are in a window. */
export function CapBox({ context, canChange }: { context: CapContext; canChange: boolean }) {
  const [editing, setEditing] = useState(false);
  return (
    <SetupSection
      id="caps"
      title={capTitle(context.scope)}
      actions={
        canChange ? (
          <button type="button" className={setupBtn} onClick={() => setEditing(true)}>
            {context.cap ? 'Cambiar' : 'Poner tope'}
          </button>
        ) : null
      }
    >
      <dl className="grid gap-5 @[640px]/workspace:grid-cols-3">
        {capFacts(context).map(([label, value, hint]) => (
          <div key={label} className="min-w-0">
            <dt className="text-sm text-text-muted">{label}</dt>
            <dd className="mt-1 text-base font-semibold text-text-main">{value}</dd>
            {hint ? <dd className="mt-0.5 text-sm text-text-muted [overflow-wrap:anywhere]">{hint}</dd> : null}
          </div>
        ))}
      </dl>
      {editing ? <CapModal context={context} onClose={() => setEditing(false)} /> : null}
    </SetupSection>
  );
}

/** What saving would do right now, said only when it changes something today. */
function effectNow(context: CapContext, next: AiCapDto | null): string | null {
  const { scope, cap, spentMicro, hasVantios } = context;
  const stoppedNow = cap && capState(spentMicro, cap).reached ? capStops(scope, cap.onLimit, hasVantios) : null;
  if (next) {
    const state = capState(spentMicro, next);
    const spent = `Este mes ya se gastaron ${formatUsd(microToCents(spentMicro))}`;
    if (state.reached) {
      const stops = capStops(scope, next.onLimit, hasVantios);
      const lead = next.capCents === 0 ? `Con un tope de ${formatUsd(0)} no queda nada para gastar` : `${spent}: con este tope`;
      return stops ? `${lead}${next.capCents === 0 ? ':' : ','} ${stops.save} apenas guardes.` : `${spent}: el aviso aparece apenas guardes.`;
    }
    if (spentMicro > 0 && state.warned) return `${spent}: el aviso aparece apenas guardes.`;
  }
  return stoppedNow ? 'Lo que hoy está frenado por este tope vuelve a funcionar apenas guardes.' : null;
}

type Errors = Partial<Record<'/capCents' | '/warnAtPercent' | '/onLimit', string>>;

export function CapModal({ context, onClose }: { context: CapContext; onClose: () => void }) {
  const { scope, cap, generalCap, hasVantios, lightModelName } = context;
  const formId = useId();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fallbackAction: AiCapAction = scope === 'general' ? (cap?.onLimit ?? DEGRADE) : (cap?.onLimit ?? WARN);
  const [capped, setCapped] = useState(Boolean(cap));
  const [text, setText] = useState(cap ? formatCents(cap.capCents) : '');
  const [warnAt, setWarnAt] = useState(cap?.warnAtPercent ?? DEFAULT_WARN_AT);
  const [onLimit, setOnLimit] = useState<AiCapAction>(fallbackAction);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  const parsed = parseCents(text);
  const cents = parsed !== null && parsed <= MAX_CAP_CENTS ? parsed : null;
  const dirty =
    capped !== Boolean(cap) ||
    (capped &&
      (cap === undefined || cents !== cap.capCents || warnAt !== cap.warnAtPercent || onLimit !== cap.onLimit));
  useUnsavedChangesGuard(dirty);
  const next = capped ? (cents === null ? undefined : { capCents: cents, warnAtPercent: warnAt, onLimit }) : null;
  const effect = dirty && next !== undefined ? effectNow(context, next) : null;
  const clear = (pointer: keyof Errors) => setErrors((prev) => ({ ...prev, [pointer]: undefined }));
  const refuseAmount = () => setErrors((prev) => ({ ...prev, '/capCents': AMOUNT_ERROR }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty) return onClose();
    if (saving) return;
    if (next === undefined) {
      refuseAmount();
      document.getElementById('capAmount')?.focus();
      return;
    }
    setSaving(true);
    setErrors({});
    try {
      if (next) await aiUsage.putCap(scope, next);
      else await aiUsage.deleteCap(scope);
      if (scope === 'general') {
        // The general cap also travels in the VantiOS settings: a kept copy would bring the old one back.
        queryClient.removeQueries({ queryKey: SETTINGS_KEY, type: 'inactive' });
        void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      }
      void queryClient.invalidateQueries({ queryKey: USAGE_KEY });
      await queryClient.invalidateQueries({ queryKey: AI_USAGE_KEY });
      toast({ title: `${capTitle(scope)} ${next ? 'guardado' : 'quitado'}`, type: 'success' });
      onClose();
    } catch (err) {
      setSaving(false);
      if (err instanceof AdminApiError && Object.keys(err.fieldErrors).length > 0) {
        setErrors(err.fieldErrors);
        toast({ title: 'Revisá los campos marcados. Tus cambios siguen acá.', type: 'error' });
      } else {
        toast({
          title: 'No se pudo guardar. Tus cambios siguen acá.',
          description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
          type: 'error',
        });
      }
    }
  };

  const name = scope === 'general' ? '' : AI_APP_NAMES[scope];
  const description =
    scope === 'general'
      ? 'Lo que se puede gastar por mes en inteligencia artificial entre todas las apps.'
      : generalCap
        ? `Lo que se puede gastar por mes en ${name}. También suma para el tope general, de ${formatUsd(generalCap.capCents)}.`
        : `Lo que se puede gastar por mes en ${name}.`;
  const stopChoice = {
    general: null,
    arconte: { label: 'Frenar la lectura automática', hint: 'Las facturas siguen entrando y se cargan a mano' },
    sellium: { label: 'Frenar el asistente', hint: 'Deja de contestar y pide una persona' },
    vantios: { label: 'Pausar VantiOS', hint: 'Fuera de las demás aplicaciones, y la voz en todas' },
  }[scope];
  const also = {
    general: `Solo cambia VantiOS. ${OTHERS_GO_ON}.`,
    arconte: onLimit === PAUSE ? 'Tampoco funcionan la comparación de modelos ni VantiOS dentro de Arconte.' : null,
    sellium: onLimit === PAUSE ? 'Tampoco funcionan los resúmenes, las pruebas del asistente ni VantiOS dentro de Sellium.' : null,
    vantios: null,
  }[scope];
  const action = (value: AiCapAction, label: string, hint?: string) => (
    <SetupRadio
      name="onLimit"
      value={value}
      checked={onLimit === value}
      onChange={() => {
        setOnLimit(value);
        clear('/onLimit');
      }}
      label={label}
      hint={hint}
    />
  );

  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title={capTitle(scope)}
      description={description}
      footer={(close) => <WindowActions formId={formId} pending={saving} onCancel={close} />}
    >
      <form id={formId} onSubmit={(event) => void submit(event)} noValidate autoComplete="off" className="space-y-5 py-1">
        <div role="radiogroup" aria-label={capTitle(scope)}>
          <SetupRadio
            name="capped"
            value="none"
            checked={!capped}
            onChange={() => setCapped(false)}
            label="Sin tope"
            hint={scope === 'general' ? 'No hay un máximo para el mes' : `${name} no tiene un tope aparte`}
          />
          <SetupRadio
            name="capped"
            value="cap"
            checked={capped}
            onChange={() => setCapped(true)}
            label="Con tope"
            hint={scope === 'general' ? 'Un máximo por mes para todas juntas' : 'Las demás aplicaciones no cambian'}
          />
        </div>
        {capped ? (
          <>
            <Field id="capAmount" label="Tope por mes" error={errors['/capCents']}>
              {(aria) => (
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                    US$
                  </span>
                  <input
                    {...aria}
                    type="text"
                    inputMode="decimal"
                    className={`${inputClass} tabular-nums`}
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      clear('/capCents');
                    }}
                    onBlur={() => (cents === null ? refuseAmount() : setText(formatCents(cents)))}
                  />
                </div>
              )}
            </Field>
            <Field
              id="warnAtPercent"
              label="Avisar al llegar a este porcentaje"
              hint={`${cents === null ? '' : `Son ${formatUsd(alertCents({ capCents: cents, warnAtPercent: warnAt }))}. `}Lo ven quienes pueden ver el consumo.`}
              error={errors['/warnAtPercent']}
            >
              {(aria) => (
                <div className="flex items-center gap-2">
                  <input
                    {...aria}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={100}
                    step={1}
                    className={`${inputClass} tabular-nums`}
                    value={warnAt}
                    onChange={(e) => {
                      setWarnAt(Number.parseInt(e.target.value, 10) || 0);
                      clear('/warnAtPercent');
                    }}
                  />
                  <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                    %
                  </span>
                </div>
              )}
            </Field>
            {/* Without VantiOS the general cap only warns: there is nothing to choose. */}
            {scope !== 'general' || hasVantios ? (
              <fieldset aria-describedby={errors['/onLimit'] ? `${formId}-onLimit` : undefined}>
                <legend className="text-sm font-semibold text-text-main">Al llegar al tope</legend>
                <div className="mt-3">
                  {scope === 'general' ? (
                    <>
                      {action(DEGRADE, 'Seguir con un modelo más económico', lightModelName)}
                      {action(PAUSE, 'Pausar VantiOS', 'Nadie lo puede usar hasta el mes siguiente')}
                    </>
                  ) : (
                    <>
                      {action(WARN, 'Avisar y seguir', 'No se corta nada; el gasto sigue contando para el general')}
                      {stopChoice ? action(PAUSE, stopChoice.label, stopChoice.hint) : null}
                    </>
                  )}
                </div>
                {also ? <p className="mt-2 text-sm text-text-muted">{also}</p> : null}
                {errors['/onLimit'] ? (
                  <p id={`${formId}-onLimit`} role="alert" className="mt-2 text-sm font-medium text-status-danger">
                    {errors['/onLimit']}
                  </p>
                ) : null}
              </fieldset>
            ) : null}
          </>
        ) : null}
        <p role="status" className={effect ? 'rounded-lg bg-status-warning-soft p-3 text-sm text-status-warning' : 'sr-only'}>
          {effect}
        </p>
      </form>
    </DraftModal>
  );
}

/** «Se llegó al tope» or «cerca del tope» of one cap, saying which; nothing while it is far. */
export function CapNotice({ context }: { context: CapContext }) {
  const { scope, cap, spentMicro, monthStart, hasVantios } = context;
  if (!cap) return null;
  const state = capState(spentMicro, cap);
  if (!state.warned) return null;
  const which = scope === 'general' ? 'tope general' : `tope de ${AI_APP_NAMES[scope]}`;
  const amount = formatUsd(cap.capCents);
  const stops = capStops(scope, cap.onLimit, hasVantios);
  const text = state.reached
    ? `Se llegó al ${which} de ${amount}. ${
        stops ? `${stops.now} hasta el 1 de ${nextMonthName(monthStart)}${stops.tail}.` : 'No se corta nada: es un aviso.'
      }`
    : `Se usó el ${state.percent} % del ${which} del mes (${formatUsd(microToCents(spentMicro))} de ${amount}). Al llegar al 100 %, ${
        stops ? stops.later : 'no se corta nada'
      }.`;
  return (
    <p
      role="status"
      className={`rounded-lg border p-3 text-sm font-medium ${
        state.reached
          ? 'border-status-danger bg-status-danger-soft text-status-danger'
          : 'border-status-warning bg-status-warning-soft text-status-warning'
      }`}
    >
      {text}
    </p>
  );
}

/** Where the month stands, for the pill of the panel. */
export function capStatus(spentMicro: number, projectedMicro: number, cap: AiCapDto): string {
  const state = capState(spentMicro, cap);
  if (state.reached) return 'Se llegó al tope';
  if (spentMicro === 0) return 'Sin datos todavía';
  if (projectedMicro > cap.capCents * MICRO_PER_CENT) return 'Va a superar el tope';
  const projected = capState(projectedMicro, cap);
  return projected.percent >= cap.warnAtPercent ? 'Cerca del tope' : 'Dentro del tope';
}
