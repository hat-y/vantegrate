'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LabTestDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { formatBusinessDate } from '@/core/modules/arconte/lib/format';
import { SetupList, SetupRowCard, setupRowLink } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { POLL_MS, TESTS_KEY, tests } from './api';
import { useModelName } from './useModelName';
import { formatSpent } from './values';
import { casesLabel, isRunning, progressOf, VERDICT_LABEL } from './verdict';

const CHIP_TONE: Record<string, string> = {
  better: 'border-status-success/30 bg-status-success-soft text-status-success',
  worse: 'border-status-danger/30 bg-status-danger-soft text-status-danger',
};
const PLAIN_TONE = 'border-border-subtle bg-surface-alt text-text-main';

const chipStyle = (verdict: string | undefined) =>
  `inline-block rounded-full border px-2 py-0.5 text-xs font-semibold ${CHIP_TONE[verdict ?? ''] ?? PLAIN_TONE}`;

/** Several models have each their own result; one, or a running test, has a single chip. */
const severalEnded = (test: LabTestDto) => !isRunning(test) && test.models.length > 1;

function ResultChip({ test, nameOf }: { test: LabTestDto; nameOf: (id: string) => string }) {
  if (severalEnded(test)) {
    return (
      <ul className="space-y-1 whitespace-normal">
        {test.models.map((m) => (
          <li key={m.model} className="flex flex-wrap items-center gap-x-2">
            <span className="[overflow-wrap:anywhere]">{nameOf(m.model)}</span>
            {m.verdict ? <span className={chipStyle(m.verdict)}>{VERDICT_LABEL[m.verdict]}</span> : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <span className={chipStyle(test.verdict)}>
      {test.verdict ? VERDICT_LABEL[test.verdict] : `En curso · ${progressOf(test)}`}
    </span>
  );
}

/** The list of the tests; also what «Nueva prueba» looks at to know whether one is running. */
export function useTests() {
  return useQuery({
    queryKey: TESTS_KEY,
    queryFn: tests.list,
    retry: false,
    refetchInterval: (query) => (query.state.data?.tests.some(isRunning) ? POLL_MS : false),
  });
}

export function LabTestsList({ onOpen }: { onOpen: (id: string) => void }) {
  const list = useTests();
  const nameOf = useModelName();
  const rows = list.data?.tests ?? [];

  const title = (t: LabTestDto) => (
    <button type="button" className={`${setupRowLink} whitespace-normal! [overflow-wrap:anywhere]`} onClick={() => onOpen(t.id)}>
      {severalEnded(t) ? `${t.models.length} modelos` : t.models.map((m) => nameOf(m.model)).join(', ')}
    </button>
  );
  const against = (t: LabTestDto) => `Contra ${nameOf(t.usedModel)}`;
  const columns: DataTableColumn<LabTestDto>[] = [
    {
      key: 'test',
      header: 'Modelo probado',
      minWidth: 170,
      rowHeader: true,
      cell: (t) => (
        <div className="whitespace-normal">
          {title(t)}
          <span className="block text-text-muted">{against(t)}</span>
        </div>
      ),
    },
    {
      key: 'result',
      header: 'Resultado',
      width: 205,
      cell: (t) => (
        <div className="whitespace-normal">
          <ResultChip test={t} nameOf={nameOf} />
        </div>
      ),
    },
    { key: 'group', header: 'Facturas', width: 105, cell: casesLabel },
    { key: 'when', header: 'Cuándo', width: 100, cell: (t) => formatBusinessDate(t.createdAt) },
    { key: 'readings', header: 'Lecturas', width: 100, align: 'right', cell: (t) => t.readingsDone },
    {
      key: 'cost',
      header: 'Costo',
      width: 100,
      align: 'right',
      cell: (t) => <span className="whitespace-normal">{formatSpent(t.costMicroUsd, t.unknownCosts)}</span>,
    },
  ];

  if (list.isError && !list.data) {
    return (
      <LoadFailure
        message={userMessage(list.error, 'No se pudieron cargar las pruebas.')}
        busy={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    );
  }
  return (
    <SetupList label="Pruebas">
      {list.data ? (
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(t) => t.id}
          ariaLabel="Pruebas"
          emptyTitle="Todavía no hay pruebas"
          renderMobileCard={(t) => (
            <SetupRowCard
              title={title(t)}
              lines={[
                against(t),
                `${casesLabel(t)} · ${formatBusinessDate(t.createdAt)}`,
                `${t.readingsDone} lecturas · ${formatSpent(t.costMicroUsd, t.unknownCosts)}`,
                <ResultChip key="result" test={t} nameOf={nameOf} />,
              ]}
            />
          )}
        />
      ) : (
        <p aria-busy="true" className="px-5 py-4 text-sm text-text-muted">
          Cargando…
        </p>
      )}
    </SetupList>
  );
}
