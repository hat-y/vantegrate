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
import { isRunning, progressOf, TEST_GROUP_LABEL, VERDICT_LABEL } from './verdict';

const CHIP_TONE: Record<string, string> = {
  better: 'border-status-success/30 bg-status-success-soft text-status-success',
  worse: 'border-status-danger/30 bg-status-danger-soft text-status-danger',
};
const PLAIN_TONE = 'border-border-subtle bg-surface-alt text-text-main';

function ResultChip({ test }: { test: LabTestDto }) {
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-semibold ${CHIP_TONE[test.verdict ?? ''] ?? PLAIN_TONE}`}
    >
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
    <button type="button" className={setupRowLink} onClick={() => onOpen(t.id)}>
      {nameOf(t.triedModel)}
    </button>
  );
  const against = (t: LabTestDto) => `Contra ${nameOf(t.usedModel)}`;
  const columns: DataTableColumn<LabTestDto>[] = [
    {
      key: 'test',
      header: 'Modelo probado',
      minWidth: 220,
      rowHeader: true,
      cell: (t) => (
        <div className="whitespace-normal">
          {title(t)}
          <span className="block text-text-muted">{against(t)}</span>
        </div>
      ),
    },
    { key: 'group', header: 'Facturas', minWidth: 120, cell: (t) => TEST_GROUP_LABEL[t.group] },
    { key: 'when', header: 'Cuándo', minWidth: 110, cell: (t) => formatBusinessDate(t.createdAt) },
    { key: 'readings', header: 'Lecturas', minWidth: 90, align: 'right', cell: (t) => t.readingsDone },
    {
      key: 'cost',
      header: 'Costo',
      minWidth: 110,
      align: 'right',
      cell: (t) => <span className="whitespace-normal">{formatSpent(t.costMicroUsd, t.unknownCosts)}</span>,
    },
    { key: 'result', header: 'Resultado', minWidth: 250, cell: (t) => <ResultChip test={t} /> },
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
                `${TEST_GROUP_LABEL[t.group]} · ${formatBusinessDate(t.createdAt)}`,
                `${t.readingsDone} lecturas · ${formatSpent(t.costMicroUsd, t.unknownCosts)}`,
                <ResultChip key="result" test={t} />,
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
