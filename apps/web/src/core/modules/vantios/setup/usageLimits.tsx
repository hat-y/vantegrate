'use client';

import React from 'react';
import type { VantiosLimitAction } from '@vantegrate/api-types';
import { SetupRadio, SetupSection } from '@/core/setup/components/ui';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import type { SettingsEditor } from './settingsEditor';
import { Field, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
const DEGRADE = 'degrade' as VantiosLimitAction;
const PAUSE = 'pause' as VantiosLimitAction;

export function LimitSections({
  editor,
  lightModelName,
  effect,
  renewal,
}: {
  editor: SettingsEditor;
  lightModelName: string;
  effect: string;
  renewal: string;
}) {
  const { draft, errors, update } = editor;
  return (
    <>
      <SetupSection id="caps" layout="split" title="Presupuesto" hint={renewal}>
        <Field
          id="budget"
          label="Presupuesto mensual del cliente (USD)"
          hint="Se guarda en centavos, sin redondeos. Se renueva el día 1 de cada mes a las 00:00, hora de Buenos Aires."
          error={errors['/monthlyBudgetCents']}
        >
          {(aria) => (
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                US$
              </span>
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                className={`${inputClass} text-right tabular-nums`}
                value={editor.budgetText}
                onChange={(e) => editor.onBudgetChange(e.target.value)}
                onBlur={editor.onBudgetBlur}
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
              className={`${inputClass} text-right tabular-nums`}
              value={draft.warnAtPercent}
              onChange={(e) => update({ warnAtPercent: Number.parseInt(e.target.value, 10) || 0 })}
            />
          )}
        </Field>
        {VANTIOS_USER_CAP_UI_ENABLED ? (
          <Field
            id="userCap"
            label="Tope mensual por persona (opcional)"
            hint="En USD, se guarda en centavos. Vacío = sin tope por persona. Cada persona tiene el suyo: al llegar, se aplica «Al llegar al presupuesto» solo a esa persona y el resto sigue."
            error={errors['/userMonthlyCapCents']}
          >
            {(aria) => (
              <div className="flex items-center gap-2">
                <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                  US$
                </span>
                <input
                  {...aria}
                  type="text"
                  inputMode="decimal"
                  placeholder="Sin tope"
                  className={`${inputClass} text-right tabular-nums`}
                  value={editor.capInput}
                  onChange={(e) => editor.onCapChange(e.target.value)}
                  onBlur={editor.onCapBlur}
                />
              </div>
            )}
          </Field>
        ) : null}
      </SetupSection>
      <SetupSection id="on-limit" layout="split" title="Al llegar al tope" hint="Qué hace VantiOS.">
        <div role="radiogroup" aria-labelledby="h-on-limit">
          {(
            [
              [
                DEGRADE,
                'Seguir con un modelo más económico',
                `VantiOS sigue respondiendo, con menos capacidad (${lightModelName}), hasta que arranque el mes siguiente, para todas las personas del cliente.`,
              ],
              [
                PAUSE,
                'Pausar VantiOS',
                'El chat avisa que está en pausa y no gasta nada más hasta el 1 del mes siguiente, para todas las personas del cliente.',
              ],
            ] as const
          ).map(([value, title, text]) => (
            <SetupRadio
              key={value}
              name="onLimit"
              value={value}
              checked={draft.onLimit === value}
              onChange={() => update({ onLimit: value })}
              label={title}
              hint={text}
            />
          ))}
        </div>
        <p className="border-t border-border-subtle pt-3 text-xs text-text-muted" aria-live="polite">
          {effect}
        </p>
      </SetupSection>
    </>
  );
}
