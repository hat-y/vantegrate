'use client';

import React, { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCaseGroup, LabTestEstimateDto, LabTestEstimateRequest } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { modelOption } from '@/core/modules/vantios/setup/ModelPicker';
import { formatBusinessDate } from '@/core/modules/arconte/lib/format';
import { formatCents, formatUsd, parseCents } from '@/core/modules/vantios/setup/money';
import { DraftModal } from '@/core/setup/components/ui/DraftModal';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '@/core/setup/components/ui';
import { microToCents } from '@/core/modules/vantios/setup/usageMath';
import { MODELS_KEY, models, SETTINGS_KEY, settingsPage, TESTS_KEY, tests } from './api';
import { useTests } from './LabTestsList';
import { SETTINGS_HREF } from './section';
import { isRunning } from './verdict';

/** As `LAB_TEST_MIN_INVOICES` and `LAB_TEST_MODELS` of `vantegrate-core-types`. */
const MAX_MODELS = 3;
const MIN_INVOICES = 30;
/** The bounds of the API. */
const MIN_CENTS = 10;
const MAX_CENTS = 100_000;

const linkStyle = 'font-semibold text-primary underline underline-offset-4';

const MODEL_LABEL = ['Modelo a probar', 'Segundo modelo', 'Tercer modelo'];
const REMOVE_LABEL = ['Quitar el primer modelo', 'Quitar el segundo modelo', 'Quitar el tercer modelo'];
const COUNT_WORD = ['', 'el', 'los dos', 'los tres', 'los cuatro'];
/** How long the form has to stay still before the estimate is asked again. */
const SETTLE_MS = 300;

type Which = 'reserved' | 'improve' | 'failed' | 'chosen';

/** `value` once it stops changing; with nothing asked yet, at once. */
function useSettled(value: string | null): string | null {
  const [late, setLate] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setLate(value), late === null ? 0 : SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [value, late]);
  return late;
}

/** What the test will take, under the form. */
function Estimate({
  estimate,
  priced,
  capped,
}: {
  estimate: LabTestEstimateDto;
  priced: boolean;
  /** The start was refused for the cap of the month: that is said once, under the form. */
  capped: boolean;
}) {
  const cost = estimate.costMicroUsd;
  const warning = 'font-medium text-status-warning';
  return (
    <>
      <p>{`Va a hacer ${estimate.readings} lecturas, y algunas más si hay que confirmar un error grave.`}</p>
      {!priced ? null : typeof cost !== 'number' ? (
        <p>No se sabe cuánto va a costar.</p>
      ) : (
        <p>
          {`Entre ${COUNT_WORD[estimate.models.length]} modelos, ${
            cost < 5_000 ? 'menos de US$ 0,01' : `unos ${formatUsd(microToCents(cost))}`
          }. Sin contar las confirmaciones.`}
        </p>
      )}
      {priced && estimate.overMaximum ? (
        <p className={warning}>Pasa el máximo: se va a frenar antes de terminar. Podés empezarla igual.</p>
      ) : null}
      {capped ? null : estimate.monthLeftMicroUsd === 0 ? (
        <p className={warning}>
          No queda nada para gastar este mes.{' '}
          <Link href={SETTINGS_HREF} className={linkStyle}>
            Ir a Ajustes
          </Link>
        </p>
      ) : priced && estimate.overMonth ? (
        <p className={warning}>
          {`Pasa lo que queda del mes (${formatUsd(microToCents(estimate.monthLeftMicroUsd))}): se va a frenar antes de terminar. Podés empezarla igual.`}
        </p>
      ) : null}
    </>
  );
}

export function NewTestModal({
  used,
  caseIds,
  onClose,
  onOpen,
  onCases,
}: {
  used: string;
  /** The ones picked in Casos. */
  caseIds?: string[];
  onClose: () => void;
  onOpen: (id: string) => void;
  onCases: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const catalogue = useQuery({ queryKey: MODELS_KEY, queryFn: models, retry: false });
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: settingsPage, retry: false });
  const all = useTests().data?.tests ?? [];
  const running = all.find(isRunning);
  const ended = all.filter((t) => !isRunning(t));

  const [picks, setPicks] = useState(['']);
  const [which, setWhich] = useState<Which>(caseIds ? 'chosen' : 'reserved');
  const [from, setFrom] = useState('');
  /** `null` until the person writes: it follows the maximum of Ajustes. */
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);

  const allowed = settings.data?.settings.maxTestCents;
  const max = typed ?? (allowed === undefined ? '' : formatCents(allowed));
  const chosen = picks.filter(Boolean);
  const nameOf = (id: string) => catalogue.data?.models.find((m) => m.id === id)?.name ?? id;
  const selection =
    which === 'chosen'
      ? { caseIds }
      : which === 'failed'
        ? from
          ? { fromTestId: from }
          : null
        : { group: which as LabCaseGroup };

  const cents = parseCents(max);
  // Before a model is chosen, the one in use stands in: the count does not depend on which.
  const asked =
    selection && !settings.isPending
      ? JSON.stringify({
          models: chosen.length > 0 ? chosen : [used],
          ...selection,
          ...(cents === null ? {} : { maxCostCents: cents }),
        } satisfies LabTestEstimateRequest)
      : null;
  const settled = useSettled(asked);
  // One entry per form: an answer that arrives late lands on a form nobody is looking at.
  const found = useQuery({
    queryKey: [...TESTS_KEY, 'estimate', settled],
    queryFn: () => tests.estimate(JSON.parse(settled!) as LabTestEstimateRequest),
    enabled: settled !== null,
    retry: false,
  });
  const current = asked !== null && settled === asked;
  const estimate = current ? found.data : undefined;

  const start = useMutation({
    mutationFn: (maxCostCents: number) =>
      tests.create({
        ...(chosen.length === 1 ? { model: chosen[0] } : { models: chosen }),
        ...selection,
        maxCostCents,
      }),
    onSuccess: (test) => onOpen(test.id),
    // Also after a refusal or a lost answer: it may be running.
    onSettled: () => client.invalidateQueries({ queryKey: TESTS_KEY, exact: true }),
  });
  const code = start.error instanceof AdminApiError ? start.error.code : undefined;
  const fields = start.error instanceof AdminApiError ? start.error.fieldErrors : {};

  const changePicks = (next: string[]) => {
    setPicks(next);
    start.reset();
  };
  const submit = () => {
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

  const none =
    which === 'chosen'
      ? 'No queda ningún caso de los elegidos.'
      : which === 'failed'
        ? 'No queda ningún caso de los que fallaron en esa prueba.'
        : 'No hay casos en este grupo.';
  let limit: string | null = null;
  if (which === 'chosen') {
    limit = 'Con las facturas que elegiste vas a ver qué falla, pero no se puede recomendar un cambio.';
  } else if (which === 'failed') {
    limit = 'Con las facturas que fallaron vas a ver qué falla, pero no se puede recomendar un cambio.';
  } else if (which === 'improve') {
    limit = 'Con las de «Para mejorar» vas a ver qué falla, pero no se puede recomendar un cambio.';
  } else if (estimate) {
    const { invoices, invoicesForCheaper } = estimate;
    const count = `${invoices} ${invoices === 1 ? 'factura' : 'facturas'}`;
    if (invoices < MIN_INVOICES) {
      limit = `Con ${count} vas a ver qué falla, pero para recomendar un cambio hacen falta ${MIN_INVOICES}.`;
    } else if (chosen.length > 0 && invoices < invoicesForCheaper) {
      limit =
        chosen.length === 1
          ? `Con ${count} no se puede recomendar un modelo por ser más barato: hacen falta ${invoicesForCheaper}.`
          : `Con ${count} y ${chosen.length} modelos no se puede recomendar ninguno por ser más barato: hacen falta ${invoicesForCheaper}.`;
    }
  }

  return (
    <DraftModal
      dirty={chosen.length > 0 || typed !== null}
      onClose={onClose}
      title="Nueva prueba"
      description="El modelo de hoy contra hasta tres más, con las mismas facturas."
      footer={(close) => (
        <>
          <button type="button" className={setupBtn} onClick={close}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={chosen.length === 0 || !selection || estimate?.cases === 0 || !!running || start.isPending}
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
        {picks.map((model, index) => (
          <div key={index} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <SetupField
                id={`${id}-model-${index}`}
                label={MODEL_LABEL[index]}
                error={index === 0 ? (fields['/models'] ?? fields['/model']) : undefined}
              >
                {(aria) => (
                  <select
                    {...aria}
                    className={setupInput}
                    value={model}
                    onChange={(e) => changePicks(picks.map((p, i) => (i === index ? e.target.value : p)))}
                  >
                    <option value="" disabled>
                      Elegir
                    </option>
                    {picks.every((p, i) => i === index || p !== used) ? (
                      <option value={used}>{`${nameOf(used)}, el de hoy, para comprobar`}</option>
                    ) : null}
                    {catalogue.data?.models
                      .filter((m) => m.id !== used && picks.every((p, i) => i === index || p !== m.id))
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {modelOption(m)}
                        </option>
                      ))}
                  </select>
                )}
              </SetupField>
            </div>
            {picks.length > 1 ? (
              <button
                type="button"
                className={setupBtn}
                aria-label={REMOVE_LABEL[index]}
                onClick={() => changePicks(picks.filter((_, i) => i !== index))}
              >
                Quitar
              </button>
            ) : null}
          </div>
        ))}
        {picks.length < MAX_MODELS && picks[picks.length - 1] ? (
          <button type="button" className={setupBtn} onClick={() => changePicks([...picks, ''])}>
            Agregar otro modelo
          </button>
        ) : null}
        {catalogue.isError ? (
          <LoadFailure
            message="No se pudo cargar la lista de modelos."
            busy={catalogue.isFetching}
            onRetry={() => void catalogue.refetch()}
          />
        ) : null}
        <SetupField id={`${id}-cases`} label="Facturas" error={fields['/group'] ?? fields['/caseIds']}>
          {(aria) => (
            <select
              {...aria}
              className={setupInput}
              value={which}
              onChange={(e) => {
                setWhich(e.target.value as Which);
                start.reset();
              }}
            >
              {caseIds ? (
                <option value="chosen">
                  {caseIds.length === 1 ? 'El caso elegido en Casos' : `Los ${caseIds.length} elegidos en Casos`}
                </option>
              ) : null}
              <option value="reserved">Reservados</option>
              <option value="improve">Para mejorar</option>
              <option value="failed">Los que fallaron en una prueba</option>
            </select>
          )}
        </SetupField>
        {which !== 'failed' ? null : ended.length === 0 ? (
          <p className="text-sm text-text-main">Todavía no hay pruebas terminadas.</p>
        ) : (
          <SetupField id={`${id}-from`} label="Prueba" error={fields['/fromTestId']}>
            {(aria) => (
              <select
                {...aria}
                className={setupInput}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  start.reset();
                }}
              >
                <option value="" disabled>
                  Elegir
                </option>
                {ended.map((t) => (
                  <option key={t.id} value={t.id}>
                    {`${formatBusinessDate(t.createdAt)} · ${t.models.map((m) => nameOf(m.model)).join(', ')}`}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
        )}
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
        {estimate?.cases === 0 ? (
          <p className="text-sm text-text-main">
            {none}{' '}
            <button type="button" className={linkStyle} onClick={onCases}>
              Ver los casos
            </button>
          </p>
        ) : (
          <div className="space-y-1 text-sm text-text-main">
            {estimate ? (
              <Estimate estimate={estimate} priced={chosen.length > 0} capped={code === 'LAB_CAP_REACHED'} />
            ) : current && found.isError ? null : asked ? (
              <p aria-busy="true" className="text-text-muted">
                Calculando…
              </p>
            ) : null}
            {limit ? <p className="font-medium text-status-warning">{limit}</p> : null}
          </div>
        )}
        {current && found.isError ? (
          <LoadFailure
            message="No se pudo calcular cuánto va a llevar."
            busy={found.isFetching}
            onRetry={() => void found.refetch()}
          />
        ) : null}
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
