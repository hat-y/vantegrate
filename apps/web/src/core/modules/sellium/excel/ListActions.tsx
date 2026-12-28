'use client';

/**
 * The actions of a list: Papelera, «Exportar» and «Nuevo» (sellium-excel S7). On a phone
 * everything but «Nuevo» is in «···». Each entry is there only for who holds its grant.
 */

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, FileDown, FileSpreadsheet, MoreHorizontal, PenLine, Trash2, Upload } from 'lucide-react';
import CreateEntityButton, { type CreateEntityButtonProps } from '@/core/components/entity/CreateEntityButton';
import Modal from '@/core/components/ui/Modal';
import { usePermissions } from '@/core/components/entity/PermissionProvider';
import { userMessage } from '@/core/lib/errors/userError';
import { listProfile } from '@/core/lib/registry/listProfiles';
import ActionMenu, { MENU_BUTTON, MENU_ITEM, MenuText } from './ActionMenu';
import { downloadFile } from './download';
import { agree, WORDS, type ImportObject, type ImportWords } from './words';

export interface ListActionsProps extends CreateEntityButtonProps {
  canDelete: boolean;
  /** `null`: the person may not export this list. `total`: records it holds, when known. */
  exportable: { query: string; total?: number } | null;
  /** `null`: the person may not bring records in here. */
  importHref: string | null;
}

type Format = 'xlsx' | 'csv';
const FORMAT_NAME: Record<Format, string> = { xlsx: 'Excel', csv: 'CSV' };

/** The two ways of creating: one by the form, many from a file. */
function newMenu(importHref: string, one: string, words: ImportWords, openForm: () => void) {
  return function renderItems(close: () => void) {
    return (
      <>
        <button
          type="button"
          role="menuitem"
          className={MENU_ITEM}
          onClick={() => {
            close();
            openForm();
          }}
        >
          <PenLine className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <MenuText title={`${agree(words, 'Un', 'Una')} ${one}`} hint="Completar el formulario" />
        </button>
        <Link role="menuitem" href={importHref} className={MENU_ITEM}>
          <Upload className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <MenuText title={`${agree(words, 'Muchos', 'Muchas')}, desde un Excel o CSV`} hint="Con vista previa antes de guardar" />
        </Link>
      </>
    );
  };
}

export default function ListActions({ canDelete, exportable, importHref: offered, ...create }: ListActionsProps) {
  const { canCreate, canEdit } = usePermissions();
  // Categories are offered a file only to who may also create or edit them.
  const importHref = create.objectKey === 'Category' && !canCreate && !canEdit ? null : offered;
  const words = WORDS[create.objectKey as ImportObject] ?? WORDS.Product;
  const many = listProfile(create.objectKey)?.many ?? 'registros';
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState<{ format: Format; message: string } | null>(null);

  const run = async (format: Format) => {
    if (!exportable || preparing) return;
    setFailed(null);
    setPreparing(true);
    try {
      await downloadFile(
        `/api/objects/${create.objectKey}/records/export?format=${format}&${exportable.query}`,
      );
    } catch (error) {
      setFailed({ format, message: userMessage(error, 'No se pudo generar el archivo. No se descargó nada.') });
    } finally {
      setPreparing(false);
    }
  };

  const count = exportable?.total;
  const what =
    count === undefined
      ? `Los ${many} de la lista, con los filtros y las columnas que ves.`
      : `Los ${count.toLocaleString('es-AR')} ${many}, con los filtros y las columnas que ves.`;

  return (
    <>
      {preparing ? (
        <p role="status" className="text-sm text-text-muted">
          Preparando el archivo…
        </p>
      ) : null}
      {canDelete ? (
        <Link
          href="?bin=1"
          data-testid="recycle-bin-link"
          className={`${MENU_BUTTON} ${exportable || importHref ? 'max-sm:hidden' : ''}`}
        >
          Papelera de reciclaje
        </Link>
      ) : null}
      {exportable ? (
        <ActionMenu
          className="max-sm:hidden"
          disabled={preparing}
          label={
            <>
              <FileDown className="size-4" aria-hidden="true" />
              Exportar
              <ChevronDown className="size-4" aria-hidden="true" />
            </>
          }
          note={what}
        >
          {(close) =>
            (['xlsx', 'csv'] as const).map((format) => (
              <button
                key={format}
                type="button"
                role="menuitem"
                className={MENU_ITEM}
                onClick={() => {
                  close();
                  void run(format);
                }}
              >
                <FileSpreadsheet className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <MenuText
                  title={format === 'xlsx' ? 'Excel (.xlsx)' : 'CSV'}
                  hint={format === 'xlsx' ? 'Para trabajar con precios y sumas' : 'Para cargarlo en otro sistema'}
                />
              </button>
            ))
          }
        </ActionMenu>
      ) : null}
      {exportable || importHref ? (
        <ActionMenu
          className="sm:hidden"
          disabled={preparing}
          ariaLabel="Más acciones"
          label={<MoreHorizontal className="size-5" aria-hidden="true" />}
        >
          {(close) => (
            <>
              {importHref ? (
                <Link role="menuitem" href={importHref} className={MENU_ITEM}>
                  <Upload className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  <MenuText title="Traer de Excel o CSV" hint={`${agree(words, 'Muchos', 'Muchas')} ${many} de una vez`} />
                </Link>
              ) : null}
              {exportable
                ? (['xlsx', 'csv'] as const).map((format) => (
                    <button
                      key={format}
                      type="button"
                      role="menuitem"
                      className={MENU_ITEM}
                      onClick={() => {
                        close();
                        void run(format);
                      }}
                    >
                      <FileSpreadsheet className="size-4 shrink-0 text-primary" aria-hidden="true" />
                      <MenuText
                        title={`Exportar a ${FORMAT_NAME[format]}`}
                        hint={
                          format === 'csv'
                            ? 'Para otro sistema'
                            : count === undefined
                              ? 'Con tus filtros'
                              : `${count.toLocaleString('es-AR')} ${many}, con tus filtros`
                        }
                      />
                    </button>
                  ))
                : null}
              {canDelete ? (
                <Link role="menuitem" href="?bin=1" className={MENU_ITEM}>
                  <Trash2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  <MenuText title="Papelera de reciclaje" />
                </Link>
              ) : null}
            </>
          )}
        </ActionMenu>
      ) : null}
      <CreateEntityButton
        {...create}
        menu={importHref ? (openForm) => newMenu(importHref, listProfile(create.objectKey)?.one ?? 'registro', words, openForm) : undefined}
      />
      <Modal
        open={failed !== null}
        onClose={() => setFailed(null)}
        size="sm"
        title={`No se pudo generar el ${failed ? FORMAT_NAME[failed.format] : 'archivo'}`}
        description={failed?.message}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={MENU_BUTTON} onClick={() => setFailed(null)}>
            Cerrar
          </button>
          <button
            type="button"
            className="inline-flex h-11 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90 sm:h-9"
            onClick={() => failed && void run(failed.format)}
          >
            Probar de nuevo
          </button>
        </div>
      </Modal>
    </>
  );
}
