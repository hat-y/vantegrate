'use client';

import React, { useId, useState } from 'react';
import type { VantiosLimitAction, VantiosSettingsDto } from '@vantegrate/api-types';
import { WindowActions } from '@/core/setup/components/company/WindowActions';
import { DraftModal, SetupRadio, SetupSection, setupBtn, useUnsavedChangesGuard } from '@/core/setup/components/ui';
import { VANTIOS_USER_CAP_UI_ENABLED } from './flags';
import { formatUsd } from './money';
import { useSettingsEditor } from './settingsEditor';
import { Field, inputClass } from './ui';

// The api-types package has no runtime module: enum values are written as their wire strings.
const DEGRADE = 'degrade' as VantiosLimitAction;
const PAUSE = 'pause' as VantiosLimitAction;

const alertCents = (s: VantiosSettingsDto) => Math.round((s.monthlyBudgetCents * s.warnAtPercent) / 100);

function Fact({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd className="mt-1 text-base font-semibold text-text-main">{value}</dd>
      <dd className="mt-0.5 text-sm text-text-muted [overflow-wrap:anywhere]">{hint}</dd>
    </div>
  );
}

/** The monthly cap as three facts; the fields to change it are in a window. */
export function LimitCard({
  settings,
  spentCents,
  lightModelName,
  renewalMonth,
}: {
  settings: VantiosSettingsDto;
  /** Spent this month, or `undefined` when it could not be read. */
  spentCents: number | undefined;
  lightModelName: string;
  renewalMonth: string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const renewal = `el 1 de ${renewalMonth ?? 'cada mes'}`;
  return (
    <SetupSection
      id="caps"
      title="Tope del mes"
      actions={
        <button type="button" className={setupBtn} onClick={() => setEditing(true)}>
          Cambiar
        </button>
      }
    >
      <dl className="grid gap-5 @[640px]/workspace:grid-cols-3">
        <Fact label="Tope" value={formatUsd(settings.monthlyBudgetCents)} hint={`Vuelve a cero ${renewal}`} />
        <Fact
          label="Aviso"
          value={`Al ${settings.warnAtPercent}\u00a0%`}
          hint={`Cuando se gasten ${formatUsd(alertCents(settings))}`}
        />
        {settings.onLimit === PAUSE ? (
          <Fact label="Al llegar al tope" value="VantiOS se pausa" hint={`Vuelve ${renewal}`} />
        ) : (
          <Fact label="Al llegar al tope" value="Sigue con un modelo más económico" hint={lightModelName} />
        )}
      </dl>
      {editing ? (
        <LimitModal
          settings={settings}
          spentCents={spentCents}
          lightModelName={lightModelName}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </SetupSection>
  );
}

/** What saving would do right now, said only when it changes something today. */
function effectNow(draft: VantiosSettingsDto, spentCents: number | undefined): string | null {
  if (!spentCents) return null;
  const spent = `Este mes ya se gastaron ${formatUsd(spentCents)}`;
  if (spentCents >= draft.monthlyBudgetCents) {
    return `${spent}: con este tope, VantiOS ${
      draft.onLimit === PAUSE ? 'se pausa' : 'pasa al modelo económico'
    } apenas guardes.`;
  }
  return spentCents >= alertCents(draft) ? `${spent}: el aviso aparece apenas guardes.` : null;
}

function LimitModal({
  settings,
  spentCents,
  lightModelName,
  onClose,
}: {
  settings: VantiosSettingsDto;
  spentCents: number | undefined;
  lightModelName: string;
  onClose: () => void;
}) {
  const formId = useId();
  const editor = useSettingsEditor(settings);
  const { draft, errors, update, dirty, saving } = editor;
  useUnsavedChangesGuard(dirty);
  const effect = effectNow(draft, spentCents);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || (await editor.save())) onClose();
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title="Tope del mes"
      description="Lo que se puede gastar en VantiOS entre todos."
      footer={(close) => <WindowActions formId={formId} pending={saving} onCancel={close} />}
    >
      <form id={formId} onSubmit={(event) => void submit(event)} noValidate autoComplete="off" className="space-y-5 py-1">
        <Field id="budget" label="Tope por mes" error={errors['/monthlyBudgetCents']}>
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
                value={editor.budgetText}
                onChange={(e) => editor.onBudgetChange(e.target.value)}
                onBlur={editor.onBudgetBlur}
              />
            </div>
          )}
        </Field>
        <Field
          id="warnAtPercent"
          label="Avisar al llegar a este porcentaje"
          hint={`Son ${formatUsd(alertCents(draft))}. Lo ven quienes pueden ver el consumo.`}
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
                value={draft.warnAtPercent}
                onChange={(e) => update({ warnAtPercent: Number.parseInt(e.target.value, 10) || 0 })}
              />
              <span aria-hidden="true" className="text-sm font-semibold text-text-muted">
                %
              </span>
            </div>
          )}
        </Field>
        {VANTIOS_USER_CAP_UI_ENABLED ? (
          <Field
            id="userCap"
            label="Tope por persona (opcional)"
            hint="Al llegar, se frena solo esa persona. Vacío: sin tope por persona."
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
                  className={`${inputClass} tabular-nums`}
                  value={editor.capInput}
                  onChange={(e) => editor.onCapChange(e.target.value)}
                  onBlur={editor.onCapBlur}
                />
              </div>
            )}
          </Field>
        ) : null}
        <fieldset>
          <legend className="text-sm font-semibold text-text-main">Al llegar al tope</legend>
          <div className="mt-3">
            <SetupRadio
              name="onLimit"
              value={DEGRADE}
              checked={draft.onLimit !== PAUSE}
              onChange={() => update({ onLimit: DEGRADE })}
              label="Seguir con un modelo más económico"
              hint={lightModelName}
            />
            <SetupRadio
              name="onLimit"
              value={PAUSE}
              checked={draft.onLimit === PAUSE}
              onChange={() => update({ onLimit: PAUSE })}
              label="Pausar VantiOS"
              hint="Nadie lo puede usar hasta el mes siguiente"
            />
          </div>
        </fieldset>
        <p role="status" className={effect ? 'rounded-lg bg-status-warning-soft p-3 text-sm text-status-warning' : 'sr-only'}>
          {effect}
        </p>
      </form>
    </DraftModal>
  );
}
