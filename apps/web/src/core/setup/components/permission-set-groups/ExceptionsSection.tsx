'use client';

import React, { useState } from 'react';
import { Minus } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import Modal from '@/core/components/ui/Modal';
import { plural } from '../permission-sets/permissionSetMeta';
import {
  SetupField,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  setupBtn,
  setupBtnPrimary,
  setupInput,
} from '../ui';

export interface ExceptionsSectionProps {
  /** Grant keys the draft takes away. */
  mutes: string[];
  /** Grant keys the included sets give that are not an exception yet. */
  candidates: string[];
  phraseOf: (key: string) => string;
  /** Labels of the included sets that give a key. */
  allowedBy: (key: string) => string[];
  loading: boolean;
  failed: boolean;
  failedMessage?: string;
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
}

type Row = { key: string; phrase: string; by: string };

/** «Excepciones»: permissions the group takes away even if an included set has them. */
export function ExceptionsSection({
  mutes,
  candidates,
  phraseOf,
  allowedBy,
  loading,
  failed,
  failedMessage,
  onAdd,
  onRemove,
}: ExceptionsSectionProps) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const ready = !failed && !loading;
  const rows: Row[] = ready
    ? mutes.map((key) => ({ key, phrase: phraseOf(key), by: allowedBy(key).join(', ') || 'Ningún conjunto' }))
    : [];
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => !q || `${r.phrase} ${r.by}`.toLowerCase().includes(q));

  const name = (row: Row) => (
    <span className="block truncate font-semibold text-text-main" title={row.key}>
      {row.phrase}
    </span>
  );
  const menu = (row: Row) => (
    <SetupRowMenu
      label={row.phrase}
      items={[{ label: 'Quitar excepción', icon: Minus, danger: true, onSelect: () => onRemove(row.key) }]}
    />
  );
  const columns: DataTableColumn<Row>[] = [
    { key: 'phrase', header: 'No puede', minWidth: 220, rowHeader: true, cell: name },
    {
      key: 'by',
      header: 'Lo permitía',
      minWidth: 220,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (row) => row.by,
    },
    {
      key: 'menu',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 76,
      align: 'right',
      cell: menu,
    },
  ];

  return (
    <>
      <SetupList
        id="excepciones"
        title="Excepciones"
        hint="Lo que este grupo quita, aunque un conjunto lo permita."
        filters={
          <>
            <SetupSearch id="psg-mutes-find" label="Buscar una excepción" placeholder="Buscar una excepción" value={query} onChange={setQuery} />
            <button type="button" className={`${setupBtnPrimary} max-sm:w-full`} disabled={!ready} onClick={() => setAdding(true)}>
              Agregar excepción
            </button>
          </>
        }
        count={ready ? `${shown.length} de ${plural(rows.length, 'excepción', 'excepciones')}` : undefined}
      >
        {failed ? (
          <p role="alert" className="p-4 text-sm text-status-danger sm:px-5">
            {failedMessage ?? 'No se pudieron cargar las excepciones del grupo.'}
          </p>
        ) : loading ? (
          <p className="p-4 text-sm text-text-muted sm:px-5">Cargando excepciones…</p>
        ) : (
          <DataTable
            rows={shown}
            columns={columns}
            rowKey={(row) => row.key}
            ariaLabel="Excepciones"
            emptyNode={
              <p className="p-6 text-center text-sm text-text-muted">
                {rows.length === 0 ? 'Este grupo no tiene excepciones.' : 'Ninguna excepción coincide con la búsqueda.'}
              </p>
            }
            renderMobileCard={(row) => <SetupRowCard title={name(row)} lines={[`Lo permitía: ${row.by}`]} aside={menu(row)} />}
          />
        )}
      </SetupList>

      {adding && ready ? (
        <AddExceptionModal
          options={candidates.map((key) => ({ key, phrase: phraseOf(key) }))}
          onClose={() => setAdding(false)}
          onAdd={(key) => {
            setAdding(false);
            onAdd(key);
          }}
        />
      ) : null}
    </>
  );
}

function AddExceptionModal({
  options,
  onAdd,
  onClose,
}: {
  options: { key: string; phrase: string }[];
  onAdd: (key: string) => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState('');
  const sorted = [...options].sort((a, b) => a.phrase.localeCompare(b.phrase, 'es'));
  const pick = sorted.some((o) => o.key === choice) ? choice : (sorted[0]?.key ?? '');
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      title="Agregar excepción"
      description="Quita algo puntual que los conjuntos del grupo permiten."
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={setupBtn} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={setupBtnPrimary} disabled={!pick} onClick={() => onAdd(pick)}>
            Agregar excepción
          </button>
        </div>
      }
    >
      <div className="py-1">
        {sorted.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">
            Los conjuntos incluidos no tienen más permisos para quitar.
          </p>
        ) : (
          <SetupField id="psg-add-exception" label="Qué le quitás" hint="Solo aparece lo que el grupo permite hoy.">
            {(aria) => (
              <select {...aria} value={pick} onChange={(e) => setChoice(e.target.value)} className={setupInput}>
                {sorted.map((o) => (
                  <option key={o.key} value={o.key} title={o.key}>
                    {o.phrase}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
        )}
      </div>
    </Modal>
  );
}
