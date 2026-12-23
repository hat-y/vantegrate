'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ExternalLink, Minus } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import Modal from '@/core/components/ui/Modal';
import type { PermissionSetDto } from '../../permissions/types';
import { plural } from '../permission-sets/permissionSetMeta';
import {
  CellText,
  SetupList,
  SetupRadio,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  plainDescription,
  setupBtn,
  setupBtnPrimary,
  setupRowLink,
  mayLeave,
} from '../ui';

export interface IncludedSetsSectionProps {
  /** Keys of the sets the draft includes, in display order. */
  includedKeys: string[];
  /** Every set of the tenant (`null` while it loads or if it failed). */
  allSets: PermissionSetDto[] | null;
  failed: boolean;
  onRetry: () => void;
  /** Labels known for a key even if `allSets` has not arrived (the group's saved components). */
  knownLabels: Record<string, string>;
  onAdd: (key: string) => void;
  onRemove: (key: string) => void;
  /** Taking a set out needs the sets and the exception loaded. */
  removeDisabled?: boolean;
  removeBlockedReason?: string | null;
}

type Row = { key: string; label: string; description: string | null };

const hrefOf = (key: string) => `/setup/administracion/permission-sets?key=${encodeURIComponent(key)}`;

/** «Conjuntos incluidos»: the sets whose permissions every person of the group receives. */
export function IncludedSetsSection({
  includedKeys,
  allSets,
  failed,
  onRetry,
  knownLabels,
  onAdd,
  onRemove,
  removeDisabled = false,
  removeBlockedReason = null,
}: IncludedSetsSectionProps) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const byKey = new Map((allSets ?? []).map((s) => [s.key, s]));
  const rows: Row[] = includedKeys.map((key) => ({
    key,
    label: byKey.get(key)?.label ?? knownLabels[key] ?? key,
    description: plainDescription(byKey.get(key)?.description),
  }));
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => !q || `${r.label} ${r.description ?? ''}`.toLowerCase().includes(q));

  const name = (row: Row) => (
    <Link href={hrefOf(row.key)} className={setupRowLink} title={row.label}>
      {row.label}
    </Link>
  );
  const menu = (row: Row) => (
    <SetupRowMenu
      label={row.label}
      items={[
        {
          label: 'Abrir',
          icon: ExternalLink,
          onSelect: () => {
            if (mayLeave(hrefOf(row.key))) router.push(hrefOf(row.key));
          },
        },
        {
          label: 'Quitar del grupo',
          icon: Minus,
          danger: true,
          disabled: removeDisabled,
          title: removeBlockedReason ?? undefined,
          onSelect: () => onRemove(row.key),
        },
      ]}
    />
  );
  const columns: DataTableColumn<Row>[] = [
    { key: 'name', header: 'Nombre', minWidth: 200, rowHeader: true, cell: name },
    {
      key: 'description',
      header: 'Para qué sirve',
      minWidth: 240,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (row) => (row.description ? <CellText text={row.description} lines={2} /> : '—'),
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
        id="conjuntos-incluidos"
        title="Conjuntos incluidos"
        hint="Las personas del grupo reciben los permisos de todos."
        filters={
          <>
            <SetupSearch id="psg-sets-find" label="Buscar un conjunto" placeholder="Buscar un conjunto" value={query} onChange={setQuery} />
            <button
              type="button"
              className={`${setupBtnPrimary} max-sm:w-full`}
              disabled={allSets === null}
              onClick={() => setAdding(true)}
            >
              Agregar conjunto
            </button>
          </>
        }
        count={`${shown.length} de ${plural(rows.length, 'conjunto', 'conjuntos')}`}
      >
        {failed ? (
          <div role="alert" className="space-y-3 border-b border-border-subtle p-4 text-sm text-status-danger sm:px-5">
            <p>No se pudieron cargar los conjuntos de permisos.</p>
            <button type="button" className={setupBtn} onClick={onRetry}>
              Reintentar
            </button>
          </div>
        ) : null}
        {removeBlockedReason ? (
          <p className="border-b border-border-subtle px-4 py-3 text-sm text-status-danger sm:px-5">{removeBlockedReason}</p>
        ) : null}
        <DataTable
          rows={shown}
          columns={columns}
          rowKey={(row) => row.key}
          ariaLabel="Conjuntos incluidos"
          emptyNode={
            <p className="p-6 text-center text-sm text-text-muted">
              {rows.length === 0
                ? 'Este grupo no tiene conjuntos todavía. Agregá uno para darle permisos.'
                : 'Ningún conjunto coincide con la búsqueda.'}
            </p>
          }
          renderMobileCard={(row) => <SetupRowCard title={name(row)} lines={[row.description]} aside={menu(row)} />}
        />
      </SetupList>

      {adding && allSets ? (
        <AddSetModal
          available={allSets.filter((s) => !includedKeys.includes(s.key))}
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

function AddSetModal({
  available,
  onAdd,
  onClose,
}: {
  available: PermissionSetDto[];
  onAdd: (key: string) => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState('');
  // A stale pick falls back to the first available set; no effect needed.
  const pick = available.some((s) => s.key === choice) ? choice : (available[0]?.key ?? '');
  return (
    <Modal
      open
      mobileSheet
      size="sm"
      onClose={onClose}
      title="Agregar conjunto"
      description="Las personas del grupo reciben también estos permisos."
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={setupBtn} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={setupBtnPrimary} disabled={!pick} onClick={() => onAdd(pick)}>
            Agregar
          </button>
        </div>
      }
    >
      {available.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">No quedan conjuntos para agregar.</p>
      ) : (
        <div role="radiogroup" aria-label="Conjunto para agregar" className="py-1">
          {available.map((s) => (
            <SetupRadio
              key={s.key}
              name="psg-add-set"
              value={s.key}
              checked={pick === s.key}
              onChange={() => setChoice(s.key)}
              label={s.label}
              hint={plainDescription(s.description) ?? undefined}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}
