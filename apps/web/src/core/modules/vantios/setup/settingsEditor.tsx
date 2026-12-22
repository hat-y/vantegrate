'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VantiosSettingsDto } from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { SaveBar, SetupPageHeader } from '@/core/setup/components/ui';
import { AdminApiError, SETTINGS_KEY, USAGE_KEY, vantiosAdmin } from './adminClient';
import { formatCents, parseCents } from './money';
import { btnPrimary } from './ui';

export const BUDGET_ERROR = 'Ingresá un monto válido, por ejemplo 150,00.';
export const BUDGET_POINTER = '/monthlyBudgetCents';
export const CAP_ERROR = 'Ingresá un monto válido, por ejemplo 25,00, o dejalo vacío para no poner tope.';
export const CAP_POINTER = '/userMonthlyCapCents';
/** The API stores the cap as a 32-bit number of cents. */
const MAX_CAP_CENTS = 2_147_483_647;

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

export type SettingsEditor = ReturnType<typeof useSettingsEditor>;

/**
 * The state of one Setup › VantiOS settings page: the saved settings, the draft being edited,
 * the field errors and the save. Every page of the group edits a part of the same settings and
 * saves the whole object, so a page never drops what another page set. The stored per-person cap
 * rides along untouched in the draft: the PUT requires it (L45) and a page that does not show
 * the cap input must not clear it.
 */
export function useSettingsEditor(initial: VantiosSettingsDto) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [saved, setSaved] = useState(() => normalize(initial));
  const [draft, setDraft] = useState(() => normalize(initial));
  const [budgetText, setBudgetText] = useState(formatCents(initial.monthlyBudgetCents));
  const [capInput, setCapInput] = useState(() => capText(normalize(initial).userMonthlyCapCents));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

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

  /**
   * The models were saved on their own endpoint (Modelos section): take them in without making the
   * draft dirty, so the next settings save (which carries them too) does not bring the old ones back.
   */
  const applyModels = (models: Pick<VantiosSettingsDto, 'standardModel' | 'lightModel'>) => {
    setSaved((s) => ({ ...s, ...models }));
    setDraft((d) => ({ ...d, ...models }));
    queryClient.setQueryData<VantiosSettingsDto>(SETTINGS_KEY, (s) => (s ? { ...s, ...models } : s));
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
          description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
          type: 'error',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return {
    saved,
    draft,
    errors,
    saving,
    dirty,
    update,
    budgetText,
    budgetCents,
    onBudgetChange,
    onBudgetBlur,
    capInput,
    onCapChange,
    onCapBlur,
    discard,
    applyModels,
    save,
  };
}

/** What the save bar needs of an editor (the settings editor and the models editor share it). */
export type BarEditor = Pick<SettingsEditor, 'dirty' | 'saving' | 'discard' | 'save'>;

/** The `<form>` of a settings page: Enter and Guardar save; the bar shows while there are changes. */
export function EditorForm({
  editor,
  children,
  className = 'space-y-6',
}: {
  editor: BarEditor;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <form
      noValidate
      autoComplete="off"
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
      {children}
      <SaveBar dirty={editor.dirty} saving={editor.saving} onDiscard={editor.discard} />
    </form>
  );
}

/**
 * Header, breadcrumbs and the loading, forbidden and error states shared by the Setup › VantiOS
 * settings pages. `children` runs once the settings are loaded.
 */
export function SettingsPageFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: (settings: VantiosSettingsDto) => React.ReactNode;
}) {
  const query = useQuery({ queryKey: SETTINGS_KEY, queryFn: vantiosAdmin.getSettings, retry: false });
  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'VantiOS' },
          { label: title },
        ]}
        title={title}
        description={description}
      />
      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando configuración de VantiOS…</p>
      ) : forbidden ? (
        <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para configurar VantiOS. Pedile acceso de administración a quien gestione tu
          organización.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{userMessage(query.error, 'No se pudo cargar la configuración.')}</p>
          <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        children(query.data)
      )}
    </div>
  );
}
