'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabSettingsDto, LabSettingsPageDto } from '@vantegrate/api-types';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError, parseError } from '@/core/modules/vantios/setup/adminClient';
import { PAUSE, capState, unknownUses } from '@/core/modules/vantios/setup/aiUsage';
import { formatCents, formatUsd, parseCents } from '@/core/modules/vantios/setup/money';
import { microToCents } from '@/core/modules/vantios/setup/usageMath';
import { CREDENTIALS_HREF } from '@/core/setup/components/externalCredentials/shared';
import {
  SaveBar,
  SetupField,
  SetupPageHeader,
  SetupPanel,
  SetupPanelStat,
  SetupPanelStats,
  SetupSection,
  setupInput,
  useUnsavedChangesGuard,
} from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { SETTINGS_KEY as QUERY_KEY } from './api';
import { useLabGrants } from './grants';
import { LABORATORY_SETUP_SECTION } from './section';

const PAGE = LABORATORY_SETUP_SECTION.items.find((item) => item.ID === 'ajustes')!;
const URL = '/api/setup/lab/settings';
/** The bounds of the API. */
const MAX_CAP_CENTS = 1_000_000;
const MIN_TEST_CENTS = 10;
const MAX_TEST_CENTS = 100_000;
const MAX_MARGIN = 20;
const GONE = 'La clave elegida ya no está en Credenciales externas. Elegí otra.';

/** The generated type drops the `null` the API answers and asks for. */
type LabSettings = Omit<LabSettingsDto, 'credential'> & { credential: string | null };

async function request<T>(init?: RequestInit): Promise<T> {
  const res = await fetch(URL, { cache: 'no-store', ...init });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

/** What the person typed; `credential` is '' for the key of the company. */
type Draft = { cap: string; warnAt: string; credential: string; maxTest: string; margin: string };
type Pointer = '/monthlyCapCents' | '/warnAtPercent' | '/credential' | '/maxTestCents' | '/marginPoints';

const draftOf = (saved: LabSettingsDto): Draft => ({
  cap: formatCents(saved.monthlyCapCents),
  warnAt: String(saved.warnAtPercent),
  credential: saved.credential ?? '',
  maxTest: formatCents(saved.maxTestCents),
  margin: String(saved.marginPoints),
});

function read(draft: Draft): { next: LabSettings; errors: Partial<Record<Pointer, string>> } {
  const errors: Partial<Record<Pointer, string>> = {};
  const cents = parseCents(draft.cap);
  if (cents === null) errors['/monthlyCapCents'] = 'Ingresá un monto válido, por ejemplo 40,00.';
  else if (cents > MAX_CAP_CENTS) errors['/monthlyCapCents'] = `El tope puede ser de hasta ${formatUsd(MAX_CAP_CENTS)}.`;
  const warnAt = /^\d{1,3}$/.test(draft.warnAt.trim()) ? Number(draft.warnAt) : 0;
  if (warnAt < 1 || warnAt > 100) errors['/warnAtPercent'] = 'Ingresá un número entero entre 1 y 100.';
  const maxTest = parseCents(draft.maxTest);
  if (maxTest === null) errors['/maxTestCents'] = 'Ingresá un monto válido, por ejemplo 5,00.';
  else if (maxTest < MIN_TEST_CENTS || maxTest > MAX_TEST_CENTS)
    errors['/maxTestCents'] = `Tiene que estar entre ${formatUsd(MIN_TEST_CENTS)} y ${formatUsd(MAX_TEST_CENTS)}.`;
  const margin = /^\d{1,2}$/.test(draft.margin.trim()) ? Number(draft.margin) : 0;
  if (margin < 1 || margin > MAX_MARGIN) errors['/marginPoints'] = `Ingresá un número entero entre 1 y ${MAX_MARGIN}.`;
  return {
    next: {
      monthlyCapCents: cents ?? 0,
      warnAtPercent: warnAt,
      credential: draft.credential || null,
      maxTestCents: maxTest ?? 0,
      marginPoints: margin,
    },
    errors,
  };
}

/** The month of the tests against its cap. */
function MonthPanel({ data }: { data: LabSettingsPageDto }) {
  const { monthlyCapCents: capCents, warnAtPercent } = data.settings;
  const state = capState(data.costMicroUsd, { capCents, warnAtPercent, onLimit: PAUSE });
  const left = Math.max(state.capMicro - data.costMicroUsd, 0);
  // Nobody told a cost: there is no figure, and it is not free.
  const unknown = data.costMicroUsd === 0 && data.unknownCostUses > 0;
  return (
    <SetupPanel
      id="mes"
      eyebrow="Gastado en pruebas este mes"
      title={unknown ? 'Sin costo informado' : `${formatUsd(microToCents(data.costMicroUsd))} de ${formatUsd(capCents)}`}
      subtitle="Aparte de la empresa: las pruebas no suman a su consumo ni a su tope."
      status={state.reached ? 'Se llegó al tope' : state.warned ? 'Cerca del tope' : undefined}
    >
      {data.unknownCostUses > 0 ? (
        <p className="mt-3 text-sm text-panel-muted">{unknownUses(data.unknownCostUses)}</p>
      ) : null}
      {unknown ? null : (
        <SetupPanelStats>
          <SetupPanelStat label="Quedan" value={formatUsd(microToCents(left))} />
          <SetupPanelStat label="Tope usado" value={`${state.percent} %`} />
        </SetupPanelStats>
      )}
    </SetupPanel>
  );
}

function SettingsForm({ data, readOnly }: { data: LabSettingsPageDto; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const saved = draftOf(data.settings);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Pointer, string>>>({});
  const [saving, setSaving] = useState(false);
  const shown = draft ?? saved;
  const dirty = (Object.keys(saved) as (keyof Draft)[]).some((key) => shown[key] !== saved[key]);
  const guard = useUnsavedChangesGuard(dirty);
  const gone = shown.credential !== '' && !data.credentials.some((c) => c.provider === shown.credential);

  const change = (patch: Partial<Draft>, pointer: Pointer) => {
    setDraft({ ...shown, ...patch });
    setErrors((prev) => ({ ...prev, [pointer]: undefined }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    const { next, errors: wrong } = read(shown);
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    setSaving(true);
    try {
      const settings = await request<LabSettingsDto>({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      queryClient.setQueryData<LabSettingsPageDto>(QUERY_KEY, (page) => (page ? { ...page, settings } : page));
      setDraft(null);
      toast({ title: 'Guardaste los ajustes del Laboratorio.', type: 'success' });
    } catch (err) {
      const refused = err instanceof AdminApiError ? err.fieldErrors : {};
      setErrors(refused);
      toast({
        title: 'No se pudo guardar. Tus cambios siguen acá.',
        description:
          Object.keys(refused).length > 0
            ? 'Revisá los campos marcados.'
            : userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate autoComplete="off" className="space-y-6">
      <SetupSection id="gasto" layout="split" title="Cuánto gastar" hint="Es aparte de lo que gasta la empresa. Al llegar al tope no corren más pruebas hasta el mes siguiente.">
        <div className="grid gap-4 sm:grid-cols-2">
          <SetupField id="lab-cap" label="Tope del mes (US$)" error={errors['/monthlyCapCents']}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                value={shown.cap}
                disabled={saving || readOnly}
                onChange={(e) => change({ cap: e.target.value }, '/monthlyCapCents')}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
          <SetupField id="lab-warn" label="Avisar al llegar a (%)" error={errors['/warnAtPercent']}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                value={shown.warnAt}
                disabled={saving || readOnly}
                onChange={(e) => change({ warnAt: e.target.value }, '/warnAtPercent')}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        </div>
      </SetupSection>
      <SetupSection id="prueba" layout="split" title="Cada prueba">
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <SetupField id="lab-max-test" label="Máximo por prueba (US$)" error={errors['/maxTestCents']}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                value={shown.maxTest}
                disabled={saving || readOnly}
                onChange={(e) => change({ maxTest: e.target.value }, '/maxTestCents')}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
          <SetupField
            id="lab-margin"
            label="Calidad que se acepta arriesgar (puntos)"
            hint="De 1 a 20: cuántas facturas de cada 100 se pueden leer peor a cambio de gastar o tardar menos."
            error={errors['/marginPoints']}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                value={shown.margin}
                disabled={saving || readOnly}
                onChange={(e) => change({ margin: e.target.value }, '/marginPoints')}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        </div>
      </SetupSection>
      <SetupSection id="clave" layout="split" title="Con qué clave se paga" hint="Una propia separa también la factura.">
        <SetupField
          id="lab-key"
          label="Clave de OpenRouter"
          hint={
            readOnly
              ? undefined
              : 'Para usar otra, cargala con un nombre que empiece con «OpenRouter», por ejemplo «OpenRouter pruebas».'
          }
          error={errors['/credential'] ?? (gone ? GONE : undefined)}
        >
          {(aria) => (
            <select
              {...aria}
              value={shown.credential}
              disabled={saving || readOnly}
              onChange={(e) => change({ credential: e.target.value }, '/credential')}
              className={setupInput}
            >
              <option value="">La misma que usa la empresa</option>
              {data.credentials.map((c) => (
                <option key={c.provider} value={c.provider}>
                  {c.label}
                </option>
              ))}
              {gone ? (
                <option value={shown.credential} disabled>
                  {`${shown.credential} (ya no está)`}
                </option>
              ) : null}
            </select>
          )}
        </SetupField>
        {readOnly ? null : (
          <Link
            href={CREDENTIALS_HREF}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 sm:min-h-6"
          >
            Cargar una clave en Credenciales externas
          </Link>
        )}
      </SetupSection>
      <SaveBar
        dirty={dirty}
        saving={saving}
        onDiscard={() => {
          setDraft(null);
          setErrors({});
        }}
      />
      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="Tenés cambios sin guardar"
        description="Cambios sin guardar en los ajustes del Laboratorio."
        message="Tenés cambios sin guardar en los ajustes del Laboratorio. Si salís ahora, se pierden."
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
        destructive
      />
    </form>
  );
}

export function LabSettingsPage() {
  const page = useQuery({ queryKey: QUERY_KEY, queryFn: () => request<LabSettingsPageDto>(), retry: false });
  const grants = useLabGrants();
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: LABORATORY_SETUP_SECTION.LABEL },
          { label: PAGE.LABEL },
        ]}
        title={PAGE.LABEL}
        description={PAGE.DESCRIPTION}
      />
      {page.data ? (
        <>
          <MonthPanel data={page.data} />
          {grants.loading ? null : grants.error ? (
            <p role="alert" className="text-sm font-medium text-status-danger">
              {grants.error}
            </p>
          ) : grants.settings ? null : (
            <p className="text-sm font-semibold text-text-main">Solo lectura: no tenés permiso para cambiar estos ajustes.</p>
          )}
          <SettingsForm data={page.data} readOnly={!grants.settings} />
        </>
      ) : page.isError ? (
        <LoadFailure
          message="No se pudieron cargar los ajustes."
          busy={page.isFetching}
          onRetry={() => void page.refetch()}
        />
      ) : (
        <div aria-busy="true" className="min-h-dvh rounded-xl bg-surface-alt p-5">
          <p className="text-sm text-text-muted">Cargando ajustes…</p>
        </div>
      )}
    </div>
  );
}
