'use client';

/** The controls above a list: search, filters, columns and what the saved view has to say. */

import React, { useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { FieldDefinition } from '@/core/types/customObjects';
import EntityListToolbar from './EntityListToolbar';
import ColumnPickerTrigger from './ColumnPickerTrigger';
import ViewIndicator from './ViewIndicator';
import { SECTION_BUTTON } from './RecordSection';
import { asListed } from '@/core/lib/registry/computedColumns';
import { useListViewState } from '@/core/hooks/useListViewState';
import { useSavedView } from '@/core/hooks/useSavedView';
import { useViewPreferences } from '@/core/hooks/useViewPreferences';
import { effectiveParams, isLinkedVisit, viewContent, viewDifferences } from '@/core/lib/listView';

export interface EntityListClientProps {
  objectKey: string;
  fields: FieldDefinition[];
  /** Resolved lookup options keyed by field apiName; feeds the filter panel's value selects. */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /**
   * apiNames of the columns the table draws when neither the URL nor a view names them.
   * The picker must show these as checked — an empty URL means "defaults",
   * not "zero columns".
   */
  defaultColumns: string[];
  /** The saved view could not be read: nothing is offered that would write over it. */
  viewsFailed?: boolean;
  /** The filters on screen were refused: there is nothing to save. */
  refusedFilter?: boolean;
}

export default function EntityListClient({
  objectKey,
  fields,
  lookupOptions,
  defaultColumns,
  viewsFailed = false,
  refusedFilter = false,
}: EntityListClientProps): React.ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const address = useSearchParams();
  const view = useSavedView();
  const [state, { setColumns }] = useListViewState(objectKey);
  const { status, errorMessage, save } = useViewPreferences(objectKey, view);

  const params = useMemo(() => new URLSearchParams(address?.toString()), [address]);
  const shown = useMemo(() => effectiveParams(params, view), [params, view]);
  const differences = viewDifferences(shown, view, defaultColumns);
  // A list opened from a record or a card is a look at it, not how the person wants this list.
  const differs = !viewsFailed && !refusedFilter && !isLinkedVisit(params) && Object.values(differences).some(Boolean);

  const selectedColumns = state.columns.length > 0 ? state.columns : defaultColumns;

  return (
    <>
      <EntityListToolbar
        objectKey={objectKey}
        fields={fields}
        lookupOptions={lookupOptions}
        renderColumnTrigger={() => (
          <ColumnPickerTrigger
            fields={fields.map((f) => asListed(objectKey, f))}
            selectedColumns={selectedColumns}
            onToggle={(apiName) => {
              const next = new Set(selectedColumns);
              if (next.has(apiName)) next.delete(apiName);
              else next.add(apiName);
              // Name is always preserved by setColumns (REQ-FE-COL-005).
              setColumns(Array.from(next));
            }}
          />
        )}
      />
      {viewsFailed ? (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-3 text-sm text-status-danger">
          No se pudo cargar tu vista guardada.
          <button type="button" className={SECTION_BUTTON} onClick={() => router.refresh()}>
            Reintentar
          </button>
        </div>
      ) : null}
      <ViewIndicator
        saved={view !== null}
        differs={differs}
        status={status}
        errorMessage={errorMessage}
        onSave={() => {
          void save(viewContent(shown, defaultColumns), differences).then((saved) => {
            if (saved) router.refresh();
          });
        }}
        onReset={() => {
          router.replace(pathname);
          router.refresh();
          // The buttons go away with the difference.
          document.querySelector<HTMLInputElement>('[data-search="list"]')?.focus();
        }}
      />
    </>
  );
}
