'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCaseGroup } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { modelOption } from '@/core/modules/vantios/setup/ModelPicker';
import { formatCents, formatUsd, parseCents } from '@/core/modules/vantios/setup/money';
import { DraftModal } from '@/core/setup/components/ui/DraftModal';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';
import { CASES_KEY, cases, MODELS_KEY, models, SETTINGS_KEY, settingsPage, TESTS_KEY, tests } from './api';
import { useTests } from './LabTestsList';
import { SETTINGS_HREF } from './section';
import { isRunning } from './verdict';

/** As `LAB_TEST_READINGS` and `LAB_TEST_MIN_INVOICES` of `vantegrate-core-types`. */
const READINGS = 3;
const MIN_INVOICES = 30;
/** The bounds of the API. */
const MIN_CENTS = 10;
const MAX_CENTS = 100_000;

const linkStyle = 'font-semibold text-primary underline underline-offset-4';

export function NewTestModal({
  used,
  onClose,
  onOpen,
  onCases,
}: {
  used: string;
  onClose: () => void;
  onOpen: (id: string) => void;
  onCases: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const catalogue = useQuery({ queryKey: MODELS_KEY, queryFn: models, retry: false });
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: settingsPage, retry: false });
  const list = useQuery({ queryKey: [...CASES_KEY, false], queryFn: () => cases.list(false), retry: false });
  const running = useTests().data?.tests.find(isRunning);

  const [model, setModel] = useState('');
  const [group, setGroup] = useState<LabCaseGroup>('reserved' as LabCaseGroup);
  /** `null` until the person writes: it follows the maximum of Ajustes. */
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);

  const allowed = settings.data?.settings.maxTestCents;
  const max = typed ?? (allowed === undefined ? '' : formatCents(allowed));
  const chosen = list.data?.cases.filter((c) => c.group === group).length;
  const invoices =
    list.data && (group === ('improve' as LabCaseGroup) ? list.data.improveInvoices : list.data.reservedInvoices);
  const nameOfUsed = catalogue.data?.models.find((m) => m.id === used)?.name ?? used;

  const start = useMutation({
    mutationFn: (maxCostCents: number) => tests.create({ model, group, maxCostCents }),
    onSuccess: (test) => onOpen(test.id),
    // Also after a refusal or a lost answer: it may be running.
    onSettled: () => client.invalidateQueries({ queryKey: TESTS_KEY, exact: true }),
  });
  const code = start.error instanceof AdminApiError ? start.error.code : undefined;
  const fields = start.error instanceof AdminApiError ? start.error.fieldErrors : {};

  const submit = () => {
    const cents = parseCents(max);
    const limit = allowed ?? MAX_CENTS;
    const problem =
      cents === null
        ? 'Ingresá un monto válido, por ejemplo 5,00.'
        : cents < MIN_CENTS
          ? `El mínimo es ${formatUsd(MIN_CENTS)}.`
          : cents > limit
            ? `El máximo por prueba es ${formatUsd(limit)}, según Ajustes.`
            : null;
    setWrong(problem);
    if (!problem) start.mutate(cents!);
  };

  const failure =
    start.error && Object.keys(fields).length === 0 && !(code === 'LAB_TEST_RUNNING' && running)
      ? userMessage(start.error, 'No se pudo empezar la prueba. Intentá de nuevo.')
      : null;

  return (
    <DraftModal
      dirty={model !== '' || typed !== null}
      onClose={onClose}
      title="Nueva prueba"
      description="El modelo de hoy contra otro, con las mismas facturas."
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} onClick={close}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={!model || chosen === 0 || !!running || start.isPending}
            aria-busy={start.isPending}
            onClick={submit}
          >
            Empezar prueba
          </button>
        </>
      )}
    >
      <div className="space-y-3">
        {running ? (
          <p role="status" className="text-sm font-semibold text-text-main">
            Ya hay una prueba en curso.{' '}
            <button type="button" className={linkStyle} onClick={() => onOpen(running.id)}>
              Verla
            </button>
          </p>
        ) : null}
        <SetupField id={`${id}-model`} label="Modelo a probar" error={fields['/model']}>
          {(aria) => (
            <select {...aria} className={setupInput} value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="" disabled>
                Elegir
              </option>
              <option value={used}>{`${nameOfUsed}, el de hoy, para comprobar`}</option>
              {catalogue.data?.models
                .filter((m) => m.id !== used)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelOption(m)}
                  </option>
                ))}
            </select>
          )}
        </SetupField>
        {catalogue.isError ? (
          <LoadFailure
            message="No se pudo cargar la lista de modelos."
            busy={catalogue.isFetching}
            onRetry={() => void catalogue.refetch()}
          />
        ) : null}
        <SetupField id={`${id}-group`} label="Facturas">
          {(aria) => (
            <select
              {...aria}
              className={setupInput}
              value={group}
              onChange={(e) => {
                setGroup(e.target.value as LabCaseGroup);
                start.reset();
              }}
            >
              <option value="reserved">Reservados</option>
              <option value="improve">Para mejorar</option>
            </select>
          )}
        </SetupField>
        <SetupField id={`${id}-max`} label="Máximo (US$)" error={wrong ?? fields['/maxCostCents']}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              inputMode="decimal"
              className={`${setupInput} tabular-nums`}
              value={max}
              onChange={(e) => {
                setTyped(e.target.value);
                setWrong(null);
              }}
            />
          )}
        </SetupField>
        {chosen === undefined ? null : chosen === 0 ? (
          <p className="text-sm text-text-main">
            No hay casos en este grupo.{' '}
            <button type="button" className={linkStyle} onClick={onCases}>
              Ver los casos
            </button>
          </p>
        ) : (
          <div className="space-y-1 text-sm text-text-main">
            <p>{`Va a hacer ${chosen * 2 * READINGS} lecturas, y algunas más si hay que confirmar un error grave.`}</p>
            {group === ('improve' as LabCaseGroup) ? (
              <p className="font-medium text-status-warning">
                Con las de «Para mejorar» vas a ver qué falla, pero no se puede recomendar un cambio.
              </p>
            ) : invoices! < MIN_INVOICES ? (
              <p className="font-medium text-status-warning">
                {`Con ${invoices} ${invoices === 1 ? 'factura' : 'facturas'} vas a ver qué falla, pero para recomendar un cambio hacen falta ${MIN_INVOICES}.`}
              </p>
            ) : null}
          </div>
        )}
        {failure ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {failure}{' '}
            {code === 'LAB_CAP_REACHED' || code === 'LAB_KEY_UNAVAILABLE' ? (
              <Link href={SETTINGS_HREF} className={linkStyle}>
                Ir a Ajustes
              </Link>
            ) : code === 'LAB_NO_CASES' ? (
              <button type="button" className={linkStyle} onClick={onCases}>
                Ir a Casos
              </button>
            ) : null}
          </p>
        ) : null}
      </div>
    </DraftModal>
  );
}
