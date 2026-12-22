'use client';

import { LoadFailure } from '../ui/LoadFailure';
import React from 'react';
import { Check, Minus } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import { SENSITIVE_PERMS } from '../permission-set-detail/model';
import { SetupRowCard, SetupSection } from '../ui';
import { canDoNothing, type Abilities, type ObjectAbility, type ScreenAbility, type ScreenAction } from './model';

/** Short names: they are column headers. */
const COLUMN: Record<ObjectMatrixAction, string> = {
  read: 'Ver',
  create: 'Crear',
  edit: 'Editar',
  delete: 'Eliminar',
  view_all: 'Ver los de todos',
  modify_all: 'Modificar los de todos',
};

const ACCESS: Record<Exclude<ScreenAbility['access'], null>, string> = {
  menu: 'La ve en su menú',
  open: 'Abre, sin menú',
  closed: 'No puede abrirla',
};

const accessText = (row: ScreenAbility): string | null =>
  row.access === 'closed' && row.records && !row.noPage ? 'Con un enlace, sin la app' : row.access && ACCESS[row.access];

/** The tables fit the narrow column of a person; under this width each row becomes a block. */
const CARDS_UNDER = 540;

const SENSITIVE = 'Permiso delicado: borra datos, alcanza registros de otras personas o no se puede deshacer';

function Mark({ on, sensitive }: { on: boolean; sensitive: boolean }) {
  const Icon = on ? Check : Minus;
  return (
    <span className="inline-flex justify-center" title={on && sensitive ? SENSITIVE : undefined}>
      <Icon
        aria-hidden="true"
        strokeWidth={on ? 2.5 : 2}
        className={`size-4 ${on ? (sensitive ? 'text-status-warning' : 'text-primary') : 'text-border-strong'}`}
      />
      <span className="sr-only">{on ? (sensitive ? 'Sí, permiso delicado' : 'Sí') : 'No'}</span>
    </span>
  );
}

const objectColumns: DataTableColumn<ObjectAbility>[] = [
  {
    key: 'object',
    header: 'Datos',
    minWidth: 120,
    rowHeader: true,
    cell: (row) => (
      <span
        className={`block truncate font-semibold ${row.can.size > 0 ? 'text-text-main' : 'text-text-muted'}`}
        title={row.label}
      >
        {row.label}
      </span>
    ),
  },
  ...OBJECT_MATRIX_ACTIONS.map((action): DataTableColumn<ObjectAbility> => ({
    key: action,
    header: COLUMN[action],
    width: 70,
    headerClassName: '!whitespace-normal !px-1 !text-center !align-bottom !normal-case !tracking-normal',
    cellClassName: '!px-1 !text-center',
    cell: (row) => <Mark on={row.can.has(action)} sensitive={SENSITIVE_PERMS.has(action)} />,
  })),
];

function Actions({ actions }: { actions: ReadonlyArray<ScreenAction> }) {
  if (actions.length === 0) return <span className="text-text-muted">—</span>;
  return (
    <>
      {actions.map((action, i) => (
        <React.Fragment key={action.label}>
          {i > 0 ? ' · ' : ''}
          {action.sensitive ? (
            <span className="font-semibold text-status-warning" title={SENSITIVE}>
              {action.label}
              <span className="sr-only"> (permiso delicado)</span>
            </span>
          ) : (
            <span>{action.label}</span>
          )}
        </React.Fragment>
      ))}
    </>
  );
}

const screenColumns: DataTableColumn<ScreenAbility>[] = [
  {
    key: 'screen',
    header: 'Apps',
    minWidth: 140,
    rowHeader: true,
    cellClassName: '!align-top',
    cell: (row) => (
      <>
        <span className="block truncate font-semibold text-text-main" title={row.name}>
          {row.name}
        </span>
        <span className="block text-xs text-text-muted">{row.app}</span>
      </>
    ),
  },
  {
    key: 'access',
    header: 'Acceso',
    width: 150,
    cellClassName: '!whitespace-normal !align-top text-text-muted',
    cell: (row) => accessText(row) ?? '—',
  },
  {
    key: 'actions',
    header: 'Qué puede hacer',
    minWidth: 220,
    cellClassName: '!whitespace-normal !align-top',
    cell: (row) => <Actions actions={row.actions} />,
  },
];

const FRAME = 'overflow-hidden rounded-lg border border-border-subtle';

/**
 * «Qué puede hacer»: the one way to read permissions in the Setup, for a set, a group and a person.
 * A grid of the data (object x permission) and, under it, the screens of each app with their actions.
 * It is generated, never typed. What deletes data or reaches other people's records is orange and says
 * so in its name.
 */
export function AbilitiesSection({
  hint,
  abilities,
  loadingText = 'Calculando lo que puede hacer…',
  emptyText,
  onRetry,
  children,
}: {
  hint: string;
  /** `null` while it is being worked out. */
  abilities: Abilities | null;
  loadingText?: string;
  emptyText: string;
  /** Set when what the list is worked out from could not be loaded. */
  onRetry?: () => void;
  /** What goes under the tables (what an exception takes away). */
  children?: React.ReactNode;
}) {
  return (
    <SetupSection id="que-puede-hacer" title="Qué puede hacer" hint={hint}>
      {onRetry ? (
        <LoadFailure message="No se pudo calcular lo que puede hacer." onRetry={onRetry} />
      ) : !abilities ? (
        <p className="text-sm text-text-muted">{loadingText}</p>
      ) : canDoNothing(abilities) ? (
        <p className="text-sm text-text-muted">{emptyText}</p>
      ) : (
        <>
          <div className={FRAME}>
            <DataTable
              rows={abilities.objects}
              columns={objectColumns}
              rowKey={(row) => row.resource}
              ariaLabel="Permisos sobre los datos"
              cardBreakpoint={CARDS_UNDER}
              renderMobileCard={(row) => (
                <SetupRowCard
                  dense
                  title={row.label}
                  lines={[
                    row.can.size > 0 ? (
                      <Actions
                        key="can"
                        actions={OBJECT_MATRIX_ACTIONS.filter((a) => row.can.has(a)).map((a) => ({
                          label: COLUMN[a],
                          sensitive: SENSITIVE_PERMS.has(a),
                        }))}
                      />
                    ) : null,
                  ]}
                  aside={
                    <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
                      {row.level}
                    </span>
                  }
                />
              )}
            />
          </div>
          {abilities.screens.length > 0 ? (
            <div className={FRAME}>
              <DataTable
                rows={abilities.screens}
                columns={screenColumns}
                rowKey={(row) => row.id}
                ariaLabel="Apps y acciones"
                cardBreakpoint={CARDS_UNDER}
                renderMobileCard={(row) => (
                  <SetupRowCard
                    dense
                    title={`${row.app} · ${row.name}`}
                    lines={[
                      accessText(row),
                      row.actions.length > 0 ? <Actions key="actions" actions={row.actions} /> : null,
                    ]}
                  />
                )}
              />
            </div>
          ) : null}
        </>
      )}
      {children}
    </SetupSection>
  );
}
