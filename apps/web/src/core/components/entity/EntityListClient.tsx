'use client';

// ---------------------------------------------------------------------------
// EntityListClient.tsx — Client wrapper around the EntityListToolbar that
// mounts the ColumnPicker + ViewIndicator siblings and wires the
// useViewPreferences hook (PR3b WU-8).
//
// This component is intentionally small: it owns the only Client-side
// interactivity the toolbar needs (column toggle, view-indicator status).
// The heavy lifting (URL state, auto-save lifecycle) lives in
// useViewPreferences and useListViewState.
//
// REQ-FE-COL-001, REQ-FE-VIEW-001..005.
// REQ-GEN-009: no per-object branching.
// ---------------------------------------------------------------------------

import React from 'react';
import type { FieldDefinition } from '@/core/types/customObjects';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';
import EntityListToolbar from './EntityListToolbar';
import { asListed } from '@/core/lib/registry/computedColumns';
import ColumnPickerTrigger from './ColumnPickerTrigger';
import ViewIndicator from './ViewIndicator';
import { useListViewState } from '@/core/lib/registry/useListViewState';
import { useViewPreferences } from '@/core/hooks/useViewPreferences';

export interface EntityListClientProps {
  objectKey: string;
  fields: FieldDefinition[];
  /** Resolved lookup options keyed by field apiName; feeds the filter panel's value selects. */
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  /**
   * apiNames of the columns the table draws when the URL has no `?fields=`.
   * The picker must show these as checked — an empty URL means "defaults",
   * not "zero columns".
   */
  defaultColumns: string[];
  viewId: string | null;
  baselineView: ViewPreferenceDTO | null;
}

export default function EntityListClient({
  objectKey,
  fields,
  lookupOptions,
  defaultColumns,
  viewId,
  baselineView,
}: EntityListClientProps): React.ReactElement {
  const [state, { setColumns }] = useListViewState(objectKey);
  const { status, banner, retry } = useViewPreferences({
    apiName: objectKey,
    initialViewId: viewId,
    baselineView,
  });

  // Empty `?fields=` = default projection. Seed the picker and the first
  // toggle from that set so checking a box does not collapse the table to
  // Name + one field.
  const selectedColumns =
    state.columns.length > 0 ? state.columns : defaultColumns;

  return (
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
      renderViewIndicator={() => (
        <ViewIndicator
          status={status}
          banner={banner}
          onRetry={retry}
        />
      )}
    />
  );
}
